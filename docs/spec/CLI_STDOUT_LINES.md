---
title: "CLI Machine-Interface Lines on Stdout"
---

# CLI machine-interface lines on stdout

This document specifies the lines `alcove terms apply --dry-run`, `alcove terms update --json`, `alcove signing fingerprint --json`, `alcove config show --json`, `alcove check --json`, and `alcove accept --review-only` print on stdout for a program to read. Each line is one JSON object followed by `\n`, is declared in `@alcove/cli-contract`, holds an integer `version` of which a reader takes only a value it knows, and is printable ASCII. It does not cover the event stream the CLI writes under `--event-stream`, which [CLI_EVENTS.md](CLI_EVENTS.md) specifies together with what these lines take from it: [the sanitization an event line is written with](CLI_EVENTS.md#sanitization), the [`termsChange`](CLI_EVENTS.md#a-partner-terms-change-the-run-did-not-take-on) field the apply dry-run line restates, and the [failure causes](CLI_EVENTS.md#the-failure-cause), one of which a remedy of the configuration check line names. Nor does it cover the disclosure digest, a line of the human log (see [CLI_EVENTS.md](CLI_EVENTS.md#disclosure-digest)), or the exit-code table (see [WHEN_A_RUN_FAILS.md](../WHEN_A_RUN_FAILS.md#exit-codes)) and the operator-facing description of each command (see [CLI.md](../CLI.md)). Intended readers are implementors writing a supervising process and security auditors.

## The apply dry-run line

This section is about stdout, not the event stream. It fixes the line `alcove terms apply --dry-run` prints to say what a terms update would change in the configuration ([CLI.md](../CLI.md#checking-an-update-without-applying-it)), which a supervisor such as the console reads in place of the consent display. The line is declared in `@alcove/cli-contract` (`ApplyDryRunOutput` and `APPLY_DRY_RUN_OUTPUT_VERSION` in `packages/cli-contract/src/applyDryRun.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`. An update the checks refuse is refused as without the flag, with the same exit status, and stdout holds nothing.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `received` | optional `{ "added": [string], "removed": [string] }` | The columns the partner sends beyond those received, and those it does not send, as the `error` event's [`termsChange`](CLI_EVENTS.md#a-partner-terms-change-the-run-did-not-take-on) states them; absent where they do not change. |
| `sent` | optional `{ "added": [string], "removed": [string] }` | The columns this party sends against the columns the partner receives, as `termsChange` states them; absent where they do not change. |
| `partnerDeduplicate` | optional `{ "expected": boolean, "presented": boolean }` | The partner's `deduplicate` against the value this party holds it to, as `termsChange` states it; absent where they agree. |
| `otherTerms` | array of string | Always present. The diagnostic for each other term that differs, as `termsChange` states it. |
| `stated` | array of string | Always present. A line for each change the fields above leave out, in order; a line in a column list is indented. |
| `summary` | object | Always present from a CLI that knows the field; an earlier one leaves it out. The sentences step 1 of the apply's consent display ([CLI.md](../CLI.md#applying-an-update)) shows ([The summary of a terms change](#the-summary-of-a-terms-change)). |
| `fieldWarnings` | array of string | Always present from a CLI that knows the field; an earlier one leaves it out. The sentences the command warns in of fields the next run reads with no cleaning, empty where there is none ([The field warnings](#the-field-warnings)). |

The four fields `received`, `sent`, `partnerDeduplicate` and `otherTerms` are `termsChange` without `proposalWritten`, since a dry run writes nothing, and without `partnerDeduplicateOn`, since `stated` has a line for a `deduplicate` the configuration does not record. They compare the two parties' terms. `summary` compares the configuration with what the apply would write into it, and is what a reader shows a person: it states every change the other fields do.

Every string is printable ASCII: each column name and diagnostic is escaped at construction as `termsChange` escapes it, under the same caps, and a line of `stated` that names a column holds the name so escaped. The line is written as an event line is ([Sanitization](CLI_EVENTS.md#sanitization)), each code unit outside printable ASCII as its `\uXXXX` escape, so it holds no raw control character.

### The summary of a terms change

The `summary` of the apply dry-run line, and of an `error` event's [`termsChange`](CLI_EVENTS.md#a-partner-terms-change-the-run-did-not-take-on), is declared as `TermsSummaryOutput` in `packages/cli-contract/src/termsSummary.ts`. It holds seven fields, each always present and each an array of sentences, empty where that part stays the same:

| Field | The terminal's label | What its sentences state |
| ----- | -------------------- | ------------------------ |
| `added` | Added | Each linkage field and linkage key the configuration lacks. |
| `removed` | Removed | Each linkage field and linkage key the partner's terms lack. |
| `changed` | Changed | First, each entry of the configuration's `standardization` that the write removes or replaces, and the block where none is left ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#what-applying-writes)). Then each linkage field and linkage key that differs, before and after, a key under a new name, and another order of the keys. |
| `sent` | What you send | The columns a run sends the partner before and after, and the columns the partner's terms ask for. A column asked for and not sent, or sent and not asked for, is stated where that is not new too. |
| `received` | What you receive | The columns the partner sends. |
| `results` | Who gets the results | The output direction, before and after. |
| `other` | Other terms | Every other member of the terms, and the partner's `deduplicate`. |

**One composition.** The sentences on `standardization` are the CLI's own (`cleaningChangeSentences`, `apps/cli/src/configuredCleaning.ts`). The others are those of `termsChangeSummary` (`packages/consent/src/termsChangeSummary.ts`), which the web app shows for a saved exchange ([MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-columns-a-terms-change-matches-on)). The CLI runs it over the configuration and the terms `alcove terms apply` derives from the partner's (`configuredTermsSummary`, `apps/cli/src/termsSummary.ts`). A run that stops and the apply that follows it therefore state the same change. An attended run that can continue compares the configuration with the terms a yes writes instead, and reads the columns the partner asks for from the partner's terms: a party that connects as initiator writes only the columns it receives ([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)). A yes that does not write the columns the partner asks for also writes `payload.send` as the columns the run sends by its `metadata`, where the partner gets results and the file had no list or another one, and no sentence states it, since what is sent does not change. A part the composition cannot show is still named.

**What is sent.** The columns sent are those the configuration's `metadata` discloses, where the terms give the partner a result to attach them to. A configuration with no `metadata` sends none.

**The text.** A sentence is the CLI's own words with each partner value redacted, escaped to printable ASCII, cut at the display length and put in quotes, a quote or backslash within it escaped. A sentence with a value cut or redacted says that part of the change is not shown. A reader shows the sentences as they stand: escaping one again doubles the backslashes of its escapes.

**The bound.** One part's sentences take at most 65,536 code units, each counted as its JSON string and one comma (`TERMS_SUMMARY_PART_MAX_LENGTH`). Where `sent` or `received` would take more, the CLI leaves the columns' descriptions out of its sentences, and where that is still too long, each sentence lists as many names as fit and says how many more there are. Each sentence so shortened says that part of it is not shown. Where another part would take more, the CLI leaves out the sentences that do not fit and ends the part with the sentence that says part of the change is not shown. The terminal shows every part whole. All seven parts at the bound take less than half of the 1 MiB a consumer may hold an event line to. A reader refuses a summary that lacks a part, holds a sentence that is empty or not printable ASCII, or is over the bound, and shows none of it (`termsSummaryFromUntrusted`). A part the reader does not know is left out without a word, which takes a console and a command line of different versions.

The field is additive: a CLI from before it prints no `summary`, and a reader then shows the change from the other fields.

### The field warnings

The `fieldWarnings` of the apply dry-run line holds the sentences `alcove terms apply` warns in (`termsFieldWarnings`, `apps/cli/src/termsFieldWarnings.ts`): one for each field it names, then one or more in a single string on what may not match, how to add the cleaning, and that it is added after the apply.
The same strings are the warning on stderr, a line each.

**Which fields.** A linkage field is named where all of these are so, the `standardization` block being [the one the apply leaves](EXCHANGE_FILE.md#what-applying-writes):

- a linkage key of the new terms reads it, as an element or in its condition;
- the configuration has a `standardization` block, and no entry there has the field as its `output`, or the one that does has no `steps`;
- the binding rule a run uses ([Linkage participation](PROTOCOL.md#linkage-participation-the-role-axis)) gives it a column of the `metadata` block, or, where there is no such block, would give it one from an input with one column of each type;
- a run under the terms before did not already read a field of that name and type, from that column, with no cleaning.

Such a field keeps the identity transformation ([A field no stated column serves](DEFAULT_STANDARDIZATION.md#a-field-no-stated-column-serves)).
The sentence names the field's column where its entry or the `metadata` block gives one, and otherwise the type its column has, and says which of the two reasons holds.
A run marks on its `matched on` line every field that meets the first three conditions under its own terms, whether or not a terms change brought it (`fieldsReadAsTyped`, `apps/cli/src/fieldsReadAsTyped.ts`).
A field the block lists no column for is not named: a run finds its column by name and cleans it, or stops.

**What is not checked.** The configuration holds no input file's name, and the command reads none, so no sentence says whether the input has a column for a field.

**The text and the bound.** Each field name, column name and type is redacted, escaped to printable ASCII, and cut at the display length; a name is in quotes, a quote within it escaped.
The strings together take at most 65,536 code units, counted as one part of `summary` is.
Where they would take more, the sentences that do not fit are left out, and the sentence that says part of this is not shown comes before the last string.
Stderr has every sentence.
The field is additive under the same `version`.

## The terms update line

This section is about stdout, not the event stream. It fixes the line `alcove terms update --json` prints in place of the update alone ([CLI.md](../CLI.md#making-an-update)), which a supervisor such as the console reads to learn the file the command saved the update to. The line is declared in `@alcove/cli-contract` (`TermsUpdateOutput`, `TERMS_UPDATE_OUTPUT_VERSION` and `TERMS_UPDATE_FILE_NAME_PATTERN` in `packages/cli-contract/src/termsUpdateOutput.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`. A refused update prints nothing on stdout, with or without the flag.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `update` | string | The encoded terms update, as the command prints it without the flag ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#terms-update)). |
| `updateFile` | optional string | The name of the file the command saved the update to, in the folder holding the configuration: `terms-update-<YYYYMMDD>T<HHMMSS>Z.txt`, named for the UTC time the update was made. Absent where the command saved no file; its warning on stderr says why, and where a link or a folder is at the name it gives the reason a lost race gets, that another process may have created it. |

The file is created owner-only, as the key file is ([CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md#posix-write-discipline)), and only where nothing is at the name, a link included, so it never replaces or writes through what is there. It holds the update followed by `\n`. Every string in the line is printable ASCII by construction.

## The fingerprint line

This section is about stdout, not the event stream.
It fixes the line `alcove signing fingerprint --json` prints in place of the fingerprint alone ([CLI.md](../CLI.md#output-for-a-program)), which a supervisor such as the console reads to learn the name the signing key is bound to, without reading the identity file.
The line is declared in `@alcove/cli-contract` (`FingerprintOutput` and `FINGERPRINT_OUTPUT_VERSION` in `packages/cli-contract/src/fingerprintOutput.ts`).

On exit 0, stdout holds exactly one JSON object followed by `\n`.
A refused run prints nothing on stdout, with or without the flag.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `fingerprint` | string | The fingerprint of the signing certificate the run created, loaded, or regenerated, as the command prints it without the flag. |
| `boundIdentity` | string | The party name that identity is bound to, exactly as its certificate states it, and never empty. A name the command binds is at most 1024 UTF-16 code units. On a run that loaded an identity it is the name the identity already had, whatever `--identity` gives. It can hold control and text-direction characters, so a reader escapes it before showing it. |

Every byte of the line is printable ASCII: a fingerprint is unpadded base64url, and any other character of the name is written as its `\uXXXX` escape.
A run that finds an identity and is not given `--force` leaves the identity file as it is, one of an earlier version included.

## The configuration settings line

This section is about stdout, not the event stream.
It fixes the line `alcove config show --json` prints in place of the listing ([CLI.md](../CLI.md#showing-a-configurations-settings)), for a program that shows or checks a configuration without reading the file by rules of its own.
The console starts no such command: it takes the same settings from the function the command prints them from ([SERVER_JOB_CONFIGURATION.md](SERVER_JOB_CONFIGURATION.md#showing-the-working-folders-configuration)).
The line is declared in `@alcove/cli-contract` (`ConfigShowOutput`, `CONFIG_SHOW_OUTPUT_VERSION`, `CONFIG_SETTING_SOURCES`, and `CONFIG_SETTING_PROBLEMS` in `packages/cli-contract/src/configShowOutput.ts`).

The command reads and validates the configuration as `alcove exchange` does, apart from the key, the `@path` references, and the refusal of a placeholder, which it reports as a problem instead.
It writes nothing.
On exit 0, stdout holds exactly one JSON object followed by `\n`.
A configuration that is missing, cannot be read or parsed, or is otherwise not a valid configuration is refused (exit 64) as `alcove exchange` refuses it, naming the file and the cause on stderr, and stdout holds nothing.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `settings` | array of objects | One per setting, [below](#a-setting). |

### A setting

`settings` lists each setting the file states, in the order the configuration schema reads them, the shared secret and its expiry in the `authentication` block among them.
It lists after them, as not stated, each credential of an `sftp` connection's `server` block and each of this party's own settings the file's channel takes (`ownSettingNames`, `packages/party-files/src/ownSettings.ts`), where the file does not state it.
A mapping is entered key by key, and so is each entry of a list holding a mapping or a list.
The linkage keys and the cleaning are listed in full, which the command's printed listing counts instead.
A list of plain values is one setting, and so is a transform's `params` and the connection's `provider_options`.

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `key` | string | The setting as the file spells it: snake_case keys joined by `.`, with `[N]` for the entry at index `N` of a list, such as `connection.turn[0].url`. A name that holds a colon is cut after its first one, since what follows can be a credential typed with no space after the colon, so two names cut to the same text, such as `http://a.example` and `http://b.example` under `about`, are both listed, each as `about.http:`. A name that holds a `.`, `[`, or `]` is listed as it is written, so it can give the same key as a nested setting or a list entry, as a name `a.b` and the name `b` under `a` do, or a name `a[0]` and the first entry of a list `a`; each is listed. A `key` is therefore not unique. |
| `source` | string | One of the [setting sources](#setting-sources). |
| `value` | optional | The value a run uses, as JSON: the configuration as parsed, so a `csv_delimiter` the file writes as `tab` is the tab character. Absent for a credential and for a setting the file does not state whose default the run supplies itself ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md) states each default). |
| `secret` | optional string | Present only for a credential, in place of `value`: `present` or `absent`. |
| `problems` | optional array of strings | The [problems](#setting-problems) of a setting the file states, each once. Absent where it has none, and on every setting whose source is `default`. |

A credential is one of these settings under `connection` (`isCredentialSetting`, `packages/party-files/src/credentialSettings.ts`): a key named `password`, `private_key`, `private_key_passphrase`, `credential`, `bearer`, or `api_token`, `connection.server.key`, and anything under `connection.server.provision.auth`.
The connection's `provider_options` and `authentication.shared_secret` are credentials too.
No value of a credential is in the line, in any form.

Each other string is the configuration's own, not escaped for display, and only a `key` is cut.
The line is written as an event line is ([Sanitization](CLI_EVENTS.md#sanitization)), each code unit outside printable ASCII as its `\uXXXX` escape, so it holds no raw control character and parses back to the same strings.
A supervisor that shows a string escapes it for display itself.

### Setting sources

| Source | Meaning |
| ------ | ------- |
| `file` | The file states it. |
| `default` | The file does not state it. A `value` beside it is the one the configuration schema supplies, such as `linkage_terms.linkage_strategy`. |
| `invitation` | The file states it as an acceptance records it from the partner's invitation: `expected_partner_deduplicate` and anything under `connection.invitation_relay`. |

### Setting problems

| Problem | Meaning |
| ------- | ------- |
| `placeholder` | The value holds a `REPLACE_WITH_...` placeholder, which `alcove exchange` refuses on a connection setting. |
| `typedCredential` | A credential of the SFTP server's sign-in, or of its `provision` call, is written as typed rather than as an `@path` reference, the case a command that writes a configuration warns of. |
| `ignored` | `authentication.shared_secret` or `authentication.expires`: a run reads both from the key file or the key store, never the configuration. |
| `unread` | A run with the file's other settings does not read it, such as `signing.identity_file` where `signing.mode` is not `certificate`. The `auth` of a `server.provision` block with `mode: create` does not carry it, though no run reads it. |

## The configuration check line

This section is about stdout, not the event stream.
It fixes the line `alcove check --json` prints in place of the report ([CLI.md](../CLI.md#checking-a-configuration-before-a-run)), which a supervisor such as the console reads to learn what a run of the configuration would meet on this machine and what to do about it.
The line is declared in `@alcove/cli-contract` (`CheckOutput`, `CHECK_OUTPUT_VERSION`, `CHECK_CAUSE_KINDS`, `CHECK_PATH_CAUSE_KINDS`, `CHECK_CONFIGURATION_CAUSE_KINDS`, `CHECK_RELAY_CAUSE_KINDS`, `CHECK_REMEDY_KINDS`, and `CHECK_PROBLEMS_EXIT_CODE` in `packages/cli-contract/src/checkOutput.ts` and `exitCodes.ts`).

The command reads and validates the configuration as `alcove config show` does, then checks, as the process running it sees them, each shared folder of a `filedrop` connection and each local file a setting the run reads names: each `@path` reference, `signing.identity_file` where `signing.mode` is `certificate`, and `key_store.auth.service_account_token`.
A relative path is resolved against the folder holding the configuration, as a run resolves it.
Where the `key_store` block writes no `key_store.auth.service_account_token`, the file a run reads by default, `/var/run/secrets/kubernetes.io/serviceaccount/token`, is checked at that setting.
A folder is checked as a run checks it before it connects: it is there, is a folder, can be listed, and can be read and written.
On Windows, a folder that can be read but not written to is not reported, since only writing to it would show that.
A file is opened for reading, checked to be a file, and closed with nothing read.
A named pipe or a device at the path is opened too, so a program waiting to write to that pipe sees it opened and closed.
Each check is bounded by the connection's `server_connect_timeout_ms`, and one that outlasts it is reported as a folder that could not be read and written, or a file that cannot be read.
A path is resolved before the checks start, with no time limit, as a run resolves it, so a relative path into a mount that does not answer holds the command, as it holds a run.

Where `signing.mode` is `certificate`, the command then loads the signing identity where a run finds it, with the load a run makes before it connects: at `signing.identity_file`, else at the default location, which it first checks as a file as above.
It, the key file, and the note below are the files the command reads, and the load is skipped where the check of `signing.identity_file` as a file already found a problem.
Where `signing.mode` is not `certificate`, the command looks where a run would look for the signing identity if it signed, does not check that a file there loads, and reports no problem for it.
The report says whether signed receipts are on or off and where the signing identity is; the line states only [what the configuration writes](#the-signing-settings).

Where the configuration sets no `key_store`, the command then checks the key file a run reads, at `--key-file` or `.alcove.key` beside the configuration, or the `alcove.key` there where there is no `.alcove.key`, resolved as a run resolves it: first as a file, as above, then read as a run reads it before it connects.
A stated limit: the key file is read whole and with no time limit, as a run reads it, so a large file at the path is held in memory before it is checked, one too large to read as text is reported as `keyMalformed`, and a read that does not answer holds the command, as it holds a run.
A key file that holds a key a run uses is then checked for where a run saves the rotated key: a folder holding it that this process cannot write in is a problem, except that a key file that is a mount point of its own, which a run refuses before it connects, is reported alone, since mounting the folder in its place mends both.
A mount point is decided as a run decides it, from `/proc/self/mountinfo`, so it is found on Linux only.
A folder holding the key file is tested for write access with `fs.access`, which writes nothing, and on Windows one that can be read but not written to is not reported.
A stated limit: a run also refuses a folder holding the key file that it cannot read, which the check does not report.
A file that holds no key a run reads, and a key whose shared secret has expired, which a run refuses, are problems.
A key whose shared secret expires within the window in which a run warns, after it, that the secret expires soon is not a problem, since a run uses it.
Where a `key_store` is set, a run does not read the key file, and it is not checked.

The command then reports what a run refuses in the configuration itself: a `webrtc` connection with no `connection.role`, and terms every exchange is refused under, whose legal agreement has expired or under which neither party expects a result.

With `--relay`, and only then, the command then asks the relays a `webrtc` run uses, as `alcove relay check` asks them ([CLI_DOCTOR.md](CLI_DOCTOR.md#the-relay-check)): it reads the key file or key store as a run reads it, signing in to Vault for a key store after a line on stderr naming Vault, names on stderr, before it contacts them, the provider it asks for a TURN credential, the relays, and the registrar, enrolls at the invitation's registrar where a run enrolls there, and asks the TURN relay a run allocates on and each WebSocket relay it dials.
A failed enrollment there is a problem of its own, at `connection.invitation_relay.registrar`, reported before the relays.
Where the key file has a problem, no relay is asked and nothing is contacted.
A connection that is not `webrtc` uses no relay: nothing is contacted, and a line on stderr says so.
A WebRTC configuration `alcove relay check` refuses is a `relaysNotAsked` problem where the command had already found a problem, and is otherwise refused, exit 64; a refusal the configuration alone decides comes before the sign-in to Vault.
The exception is a refusal for the missing `connection.role`, which the command has reported: no relay is asked, and a line on stderr says so.
The report, and not the line, then names each relay that answered and took what a run presents.
Without `--relay` the command contacts no host.
The command writes no file; with `--relay`, the registrar records the enrollment, as it records a run's.

On exit 0 and on exit 78, stdout holds exactly one JSON object followed by `\n`: exit 0 where `problems` is empty, and 78 (`EX_CONFIG`, as `alcove doctor` uses it) where it is not.
A configuration that is missing, cannot be read or parsed, or is not a valid configuration is refused (exit 64) as `alcove exchange` refuses it, and so is a file path written in a form that cannot name a file on this system, as `alcove exchange` refuses it; each refusal names the file and the cause on stderr, and stdout holds nothing.
With `--relay`, and where the command found no other problem, each `webrtc` configuration `alcove relay check` refuses, each key file or key store it cannot read, and each provider credential it cannot get, ends the command as it ends `alcove relay check`, with that exit code and nothing on stdout.
Where the command had found a problem, each of these is a `relaysNotAsked` problem after it, exit 78: the report states the reason, and with `--json` the reason is on stderr alone.
A fault in Alcove itself ends the command either way.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `1`. The line's schema version. A reader takes only a version it knows. |
| `problems` | array of objects | One per problem, [below](#a-problem), the shared folders first, then the files under `connection`, `signing`, and `key_store`, in that order, then the signing identity's load, then the key file, then a missing `connection.role`, then the terms, then, with `--relay`, a failed enrollment at the invitation's registrar, the TURN relay, and each WebSocket relay, or, in place of these, that the relays were not asked. Empty where the check found none. |
| `signing` | object | What the checked configuration asks for of signed receipts, [below](#the-signing-settings). Additive under the same schema version, so absent from the line of a version that does not state it. |
| `warnings` | array of objects | One per [setting a run does not use](#a-setting-a-run-does-not-use). Absent where there is none. Additive under the same schema version. |

### The signing settings

A reader learns from it which signing identity the command judged: none where `mode` is `none`, and otherwise the one at `identityFile`, or the default one where that is absent.

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `mode` | string | `signing.mode`, `none` or `certificate`. `none` where the configuration states none. |
| `identityFile` | string | `signing.identity_file` as the configuration writes it, whatever the mode. Absent where it names none. |

### A setting a run does not use

A run of the file warns of the same settings in the same words ([Settings a run does not use](EXCHANGE_FILE.md#settings-a-run-does-not-use)).
It is not a problem and does not change the exit code.

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `setting` | string | The setting, as the file spells it, such as `connection.server.username`. |
| `message` | string | The line a run warns with, not escaped for display. A name it holds is as the file writes it, with private key material removed; a `connection.provider_options` name is also cut after its first colon. |

### A problem

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `setting` | string | The setting the problem is in, as the file spells it, keyed as in [the configuration settings line](#a-setting), such as `connection.path` or `connection.turn[0].credential`. A problem with the signing identity is at `signing.identity_file`, whether or not the file writes it. A relay's is at the entry naming it: `connection.turn[N]`, `connection.websocket_relay`, `connection.invitation_relay.turn[N]`, or `connection.invitation_relay.websocket`. A failed enrollment at the invitation's registrar is at `connection.invitation_relay.registrar`. Relays that were not asked are at `connection`. A missing role is at `connection.role`, and terms every exchange is refused under are at `linkage_terms.output` or `linkage_terms.legal_agreement.expiration_date`, one problem each. A problem with the key file is at `key_store`, which a configuration whose key is in the key file does not write. |
| `cause` | object | What is wrong: `kind`, one of the [causes](#problem-causes), and the members that kind names. |
| `remedy` | object | What to do: `kind`, one of the [remedies](#remedies), and the members that kind names. |

A later version of the line adds a cause or a remedy kind, with its own members, without changing these three.
A reader that meets a kind it does not know shows the `setting` and takes no other step.

### Problem causes

A cause of a file, a folder, or the signing identity has a `path`: the absolute path this process checked, a relative one resolved against the configuration's folder.
A shared folder written as a Windows drive path, such as `C:\share`, is the exception on Linux and macOS, the container included: a run and the check both take it as the relative path `C:/share`, resolved against the working directory rather than the configuration's folder, so its cause has that relative `path`, and is `folderMissing` unless a folder is at it.
A relay's cause has a `url`: the relay's url as the configuration or the invitation writes it, or as the provider's answer names it for a `connection.turn` entry naming a provider.
The cause of a failed enrollment at the invitation's registrar has the registrar's url as the invitation writes it.
Each of the two also has `partnerRunsRelay`, a boolean: `true` where the partner's invitation names that url, at whichever setting the configuration names it, so always at the invitation's registrar.
The partner runs such a relay and is the one to ask about it; any other relay is your own, and its operator is.

| Cause | Members | Meaning |
| ----- | ------- | ------- |
| `fileMissing` | `path` | Nothing is at the file the setting names, or a folder above it is a file. For the signing identity at its default location, nothing is at that location. |
| `notAFile` | `path` | Something other than a file, such as a folder, is at the path. |
| `fileUnreadable` | `path` | This process cannot read the file, a folder above it cannot be searched, or it did not answer in time. |
| `folderMissing` | `path` | Nothing is at the shared folder's path. |
| `notAFolder` | `path` | Something other than a folder is at the shared folder's path, or a folder above it is a file. |
| `folderUnreachable` | `path` | This process could not read and write in the shared folder, or write in the folder holding the key file, or it did not answer in time. |
| `identityMalformed` | `path` | The signing identity file is not one this version reads: it is not JSON, or does not hold a signing identity. |
| `identityFormatNewer` | `path` | A newer version of Alcove wrote the signing identity, in a format this version does not read. |
| `identityFormatOlder` | `path` | The signing identity is in an older format this version does not read, or in one it could not move to its own. |
| `identityKeyUnsupported` | `path` | The signing identity has an ML-DSA-87 key, and this runtime cannot sign with ML-DSA-87. |
| `identityNameDiffers` | `path` | The signing identity's certificate is bound to a name other than `linkage_terms.identity`, the name the partner checks a receipt against. |
| `keyMalformed` | `path` | The key file does not hold a key this version reads: it is not JSON, or not in the form a key file takes, or it is too large to read as text. |
| `keyFormatNewer` | `path` | A newer version of Alcove wrote the key file, in a format this version does not read. |
| `keyExpired` | `path` | The shared secret in the key file has expired, so a run refuses it. |
| `keyFileMounted` | `path` | The key file is a mount point of its own, as a key file mounted alone into a container is, so saving the rotated key, which renames a new file over it, fails and a run refuses it. |
| `connectionRoleMissing` | none | The `webrtc` connection has no `role`, so a run refuses it. |
| `settingUnusable` | `reason` | The setting holds a value no run can use, or an `sftp` connection has no `username`. `reason` is the one `alcove exchange` states ([Settings no run can use](EXCHANGE_FILE.md#settings-no-run-can-use)). |
| `termsRefused` | `reason` | Every exchange is refused under the terms. `reason` is the one `alcove exchange` states. |
| `relayNotReached` | `url`, `partnerRunsRelay` | Nothing on this host reached the relay: the TURN relay's answer says so, or the WebSocket relay was not reached in time. On a `turns:` url, a TLS certificate this host does not trust gives the same answer. At the invitation's registrar, the enrollment got no answer: no connection was made, the host name did not resolve, or the registrar did not answer within the run's wait. |
| `relayNoAddress` | `url`, `partnerRunsRelay` | The TURN relay gave no relay address and named no cause the check reports. |
| `relayRefused` | `url`, `partnerRunsRelay` | The relay answered and refused what a run presents there: a TURN relay the credential, a WebSocket relay the proof. At the invitation's registrar, the registrar answered and did not enroll the exchange. |
| `relayCertificateNotVerified` | `url`, `partnerRunsRelay` | The WebSocket relay presented a TLS certificate that does not verify on this host. |
| `relayUnexpectedAnswer` | `url`, `partnerRunsRelay` | The WebSocket relay answered as no Alcove WebSocket relay does. |
| `relaysNotAsked` | none | No relay was asked, since `alcove relay check` refuses the configuration, cannot read its key, or cannot get its provider credential. The line does not hold the reason, which can quote a server's answer. |

### Remedies

| Remedy | Members | Meaning |
| ------ | ------- | ------- |
| `changeSetting` | `setting` | Change the setting, as the file spells it, in the configuration. Given for `connectionRoleMissing`, `settingUnusable` and `termsRefused`, with the problem's setting. Given, other than at the key file, for `notAFile`, `notAFolder`, a `fileMissing` whose folder is there, a `fileUnreadable` other than a refusal of access, and a `fileUnreadable` of the signing identity's load; for `identityMalformed`, with `signing.identity_file`; for an `identityNameDiffers` whose certificate name `linkage_terms.identity` can hold, with `linkage_terms.identity`; for a `relayRefused` at a TURN relay sent the entry's own `username` and `credential`, or a provider's credential, whoever runs the relay, with that entry; and for any other relay cause at your own relay, with its setting, but for the `runCommand`, `openOutboundAccess`, `fixClock`, `runAgainLater`, `checkNetworkPath`, `askRelayOperator`, and `trustCertificateAuthority` below. |
| `mountFolder` | `folder`, `mountPoint` | Mount the folder at that absolute path, so this process reaches it there; in a container, mount it into the container at that path. Given for `folderMissing` with the shared folder; in the published image, for a folder at a path outside the fixed mount points `/rendezvous` and `/rendezvous-out`, `mountPoint` is the one for its setting, and the text also offers mounting the folder there and changing the setting to match; `mountPoint` is absent in every other case. Given for a `folderUnreachable` other than a refusal of access or a `signInToShare` below, and for a `fileMissing` with the folder that would hold the file, where nothing is at that folder. Given for a `fileUnreadable` of the key file other than a refusal of access, with the folder holding it. Given for a `folderUnreachable` of the folder holding the key file other than a refusal of access, with that folder, and the text asks for the folder mounted writable at that path because the run saves the rotated key there, given alike for a read-only mount and for a folder that did not answer in time, which the check cannot tell apart. Given for a `keyFileMounted` with the folder holding the key file, which replaces the file mounted alone, and the text says to mount that folder instead of the key file alone and to name the key file inside it with `--key-file`. |
| `grantAccess` | `path` | Give the user this process runs as permission to read the file, or to read and write in the folder, at that absolute path; in a container, the user the container runs as. Given for a `fileUnreadable` or `folderUnreachable` where the system refused this process access to the path (`EACCES` or `EPERM`), not for a check that did not answer in time, and not for the signing identity's load. |
| `signInToShare` | `path` | Run `alcove doctor mount` on the folder at that network path as the account that will run the exchange, and give that account its own sign-in to the share if it has none. Given for a `folderUnreachable` of a shared folder written as a network path, on Windows, where the system's error is `UNKNOWN`, the code Node.js gives every Windows error it has no name for. A missing sign-in is one possible cause and not an established one, so the text also asks for the path, and whether this computer can reach the file server, to be checked. |
| `runCommand` | `command` | Run the command, given as its words, the first `alcove`. A path or a name is one word with its flag, as `--config-file=FILE`, so one that begins with `-` is read as given. Given for a `fileMissing` of the signing identity at its default location where `linkage_terms.identity` states a name, with `alcove signing fingerprint --config-file=FILE`, which makes one. In these remedies `linkage_terms.identity` states no name where it is absent, blank, the placeholder, or the example `YOUR NAME, YOUR ORGANIZATION`, padding aside. Given for `identityFormatOlder`, `identityKeyUnsupported`, and an `identityNameDiffers` whose certificate name the terms cannot hold, with that command, `--force`, and `--identity=NAME` holding the value of `linkage_terms.identity`, which replaces the identity with a new key and fingerprint that each partner who pinned the old one must trust again. Where the terms state no name and the file states one the command keeps, the command has `--force` alone. Given for a `relayRefused` at your own TURN relay sent the credential derived from the shared secret, and for one at your own WebSocket relay that closed with 4003, holding no key for the exchange, with `alcove relay enroll --config-file=FILE --key-file=FILE`. Given for a `relayRefused` at your own WebSocket relay that closed with 4004, holding another key for the exchange, with `alcove relay enroll --replace-relay-key --config-file=FILE --key-file=FILE`. At a relay the partner runs, each `relayRefused` above gets `askPartner` instead. Where `alcove relay enroll` refuses the configuration, which names no `connection.relay_registrar`, each `relayRefused` at your own relay above gets `changeSetting` with `connection.relay_registrar` instead, and `alcove check` adds to the remedy's text to run `alcove relay enroll` then, with `--replace-relay-key` for a WebSocket relay that closed with 4004, and with `--config-file=FILE` or `--key-file=FILE` where the command was given that flag. Where the configuration also lacks the `connection.turn` entry whose credential a run mints, the remedy's words name both settings and `changeSetting` names `connection.relay_registrar` alone; the configuration's load then names the missing turn entry. Given for `relaysNotAsked`, with `alcove relay check --config-file=FILE --key-file=FILE`, which states the reason again. |
| `askPartner` | `setting` | Ask the partner about the setting, whose value came from the partner's invitation or names the same relay as it. Given for each relay cause at a relay the partner runs but a `relayNotReached` given `openOutboundAccess`, a `relayRefused` given `changeSetting`, `fixClock`, `runAgainLater`, or `checkNetworkPath`, and a `relayCertificateNotVerified` given `trustCertificateAuthority`; and for a failed enrollment at the invitation's registrar but one to which no connection was made. |
| `updateAlcove` | none | Run the newer version of Alcove that wrote the file. Given for `identityFormatNewer` and `keyFormatNewer`. |
| `openOutboundAccess` | `host`, `port`, `protocol` | Give this host outbound access to `host` on `port`, an integer from 1 to 65535, over `protocol`, `tcp` or `udp`: have the port opened in the network's firewall or proxy, or run from a network that allows it. Given for a `relayNotReached` at a TURN relay, whoever runs it, with the host and port its url names, the scheme's default port where it names none, and `udp` for a url that runs over UDP, `tcp` otherwise. Given for a `relayNotReached` at a WebSocket relay, whoever runs it, only where no connection was made to its resolved host, with the host and port its url names, the scheme's default port where it names none, and `tcp`: a WebSocket relay whose host name did not resolve, whose socket opened and then closed, or that gave no answer within the check's bound after its socket opened gets `askPartner` where the partner runs it and `changeSetting` where it is your own. `alcove check` adds to the remedy's text at a relay that, if this host already has that access, the operator asks the partner whether a relay the partner runs is up, or checks that the url of your own names its address and port. Given for a failed enrollment at the invitation's registrar to which no connection was made (the `relay-registrar-unreachable` cause's `no-connection` failure), with the registrar's host and port and `tcp`. On a `turns:` url a TLS certificate this host does not trust gives the same cause, so `alcove check` adds to the remedy's text that, on a network that intercepts TLS, the operator sets the `NODE_EXTRA_CA_CERTS` environment variable to the path of its certificate authority's file. A stated limit: a TURN relay's answer does not tell a host name that did not resolve from no answer, so a TURN relay that was not reached, whoever runs it, is always given `openOutboundAccess`. A stated limit: where the socket to a WebSocket relay went through the network's proxy, the proxy resolves the host name and the check does not look it up, so such a relay whose host name did not resolve is given `openOutboundAccess`. A stated limit: a registrar that does not answer within the enrollment wait gets `askPartner`, since a dropped packet and a slow registrar look alike. |
| `nameIdentity` | none | Make the signing identity with `alcove signing fingerprint --config-file=FILE` and `--identity` followed by a name you give, such as your name, organization, and contact. Given in place of the signing identity's `runCommand` where `linkage_terms.identity` states no name (it is absent, blank, the placeholder, or the example `YOUR NAME, YOUR ORGANIZATION`, padding aside): for a `fileMissing` at its default location, and, with `--force` too, for `identityFormatOlder` and `identityKeyUnsupported` where the file states no name the command keeps. A name the command keeps is the string at `certificate.identity` in the file, where every signing identity format Alcove has written states it, when `linkage_terms.identity` could hold it and it is neither blank nor the placeholder. |
| `newInvitation` | none | Make a new shared secret with the partner: one party runs `alcove invite` and the other `alcove accept` with that invitation. Given for `keyExpired`, after removing the expired key file. Given, at the key file, for a `fileMissing` whose folder is there, `notAFile`, and `keyMalformed`, unless the key file is elsewhere, where the remedy is to name it with `--key-file`; for `notAFile`, after moving what is at the path aside; for `keyMalformed`, only where the file cannot be repaired (an older copy is not put in its place), after moving it aside; for a `fileMissing`, the text also names `alcove exchange --invitation` for an invitation the partner already sent, which saves the key. |
| `fixClock` | none | Correct this device's clock. Given for a `relayRefused` at a WebSocket relay, whoever runs it, that closed with 4005, refusing the proof as expired, without stating its own clock, so no proof could be made on that clock. `alcove check` adds that, if the relay still refuses, its operator is asked to check its clock, through the partner where the partner runs the relay. |
| `runAgainLater` | none | Run the check again later. Given for a `relayRefused` at a WebSocket relay, whoever runs it, that closed with 4008, serving as many exchanges as it allows, or with 1001, shutting down. |
| `checkNetworkPath` | none | Check the network path to the relay, including any proxy. Given for a `relayRefused` at a WebSocket relay, whoever runs it, that closed with 4007, having received no proof in time. |
| `askRelayOperator` | none | Ask the relay's operator to check the relay and its key table, or, for a relay that gave no relay address, to fix the relay. Given for a `relayRefused` at your own WebSocket relay that closed with 1011, unable to check the proof, or with 4005 after the proof was made again on the relay's own clock, which this device's clock does not cause; and for a `relayNoAddress` at your own TURN relay. At a relay the partner runs, those causes get `askPartner`. |
| `trustCertificateAuthority` | none | On a network that intercepts TLS, set the `NODE_EXTRA_CA_CERTS` environment variable to the path of its certificate authority's file (in a container, mount the file read-only and use its path there). Given for a `relayCertificateNotVerified` at a WebSocket relay, whoever runs it. `alcove check` adds that, otherwise, the relay's operator, or the partner where the partner runs the relay, is asked whether the relay's certificate is current and issued for its host. |

A stated limit: on Windows, a folder on a drive the session does not have is still reported with `mountFolder`; the text report names the drive.

`alcove relay check --json` gives each `fail` check the remedy a problem here gets for the same answer from the same relay or registrar, in the check's `remedy` member, and that problem's `partnerRunsRelay` in its `partner_runs_relay` member ([CLI_DOCTOR.md](CLI_DOCTOR.md#the-verdict-document)).

Under a remedy that replaces the signing identity, a `runCommand` with `--force` or a `nameIdentity` for a cause other than `fileMissing`, `alcove check` adds a line saying that `--force` makes a new key, and that partners who saved the old fingerprint must trust the new one.

No value of a credential is in the line: a file is checked for its type and access only, so the line holds a credential's file path and never what the file holds, and a credential written in the configuration as typed names no file and is not checked.
The signing identity and the key file are read, and the line holds their paths and never what they hold.
A relay is named by its url, and a url naming a user is refused at the configuration's load, so no relay credential is in the line.
Each string is the configuration's own, or a path or host name built from it, except the `reason` of a `settingUnusable` or `termsRefused` cause, which is text Alcove composes. A `termsRefused` reason can quote a date from the terms, and a `settingUnusable` reason a port number or a name from `standardization`, never a credential. No string is escaped for display or cut, and the line is written as [the configuration settings line](#a-setting) is, each code unit outside printable ASCII as its `\uXXXX` escape.

## The invitation review line

This section is about stdout, not the event stream. It fixes the line `alcove accept --review-only` prints ([CLI.md](../CLI.md#reviewing-an-invitation-without-accepting-it)), which a supervisor reads in place of decoding the invitation itself. The line is declared in `@alcove/cli-contract` (`InvitationReviewOutput`, `INVITATION_REVIEW_OUTPUT_VERSION`, and `INVITATION_REFUSAL_REASONS` in `packages/cli-contract/src/invitationReview.ts`).

The mode runs the checks `accept` runs on the invitation before its prompt, apart from those on what this party supplies: the read of the file, the [reading of the invitation from its text](INVITATION_TOKEN.md#reading-an-invitation-from-text), the decode, the schema, the expiry, the refusal of [a setting no exchange can use, or a character its connection endpoint may not hold](INVITATION_TOKEN.md#accepting), and the refusal of terms whose exchange cannot run. It does not refuse terms every exchange would refuse: `accept` refuses those only where it runs the exchange, and the line states them as [`refusedRuns`](#every-exchange-refused). It asks nothing, writes no file but a `--log-file` the command names, opens no connection but the one to a key store a kept configuration names, and writes nothing to fd 3.

Where a configuration is at `--config-file`, the mode runs the checks `accept` runs over a kept configuration and the key stored for it, at `--key-file` or in its `key_store`, before its prompt ([CLI.md](../CLI.md#taking-a-new-invitation-into-a-kept-configuration)): the read of the configuration, the refusal of a secret the key holds or held, of another channel, and of terms the configuration's runs would not take, and the reconcile of its linkage terms. It computes what accepting would write with the same code `accept` runs, and writes neither file.

Stdout holds exactly one JSON object followed by `\n`, on exit 0 and on a refusal alike:

- **Accepted** (exit 0): `status` is `"review"`, `invitation` holds the reviewed invitation, and `demoSiteLink` states whether it was read from a link made on the demo site.
- **Refused** (exit 64): `status` is `"refused"`, and `reason` is one of the [refusal reasons](#refusal-reasons). Stderr holds the refusal as `accept` reports it.

A failure outside these checks, such as a bad flag, prints nothing on stdout and exits with its own code.

| Field | Type | Meaning |
| ----- | ---- | ------- |
| `version` | integer | `2`. The line's schema version. A reader takes only a version it knows. |
| `status` | string | `review` or `refused`. |
| `invitation` | object | Present only on `review`. The members of the invitation listed below, each copied by name. |
| `demoSiteLink` | boolean | Present only on `review`. `true` where the invitation was read from an accept link whose origin is the demo site's, or its earlier one that redirects there (`DEMO_SITE_ORIGIN` and `REDIRECTED_DEMO_SITE_ORIGIN` in `packages/exchange-file/src/demoSiteLink.ts`), which a supervisor that offers its default relay switched off refuses. |
| `keptConfiguration` | object | Present only on `review`, and only where a configuration is at `--config-file`: what accepting would write into it and its key, and the settings of it that govern every run, [below](#over-a-kept-configuration). Additive under the same schema version: a reader that does not know it reads the line as a review of the invitation alone, which a supervisor passing no `--config-file` gets. |
| `refusedRuns` | object | Present only on `review`, and only where every exchange would be refused once the invitation is accepted: why, [below](#every-exchange-refused). Additive under the same schema version: a reader that does not know it reads the line as a review with no such warning. |
| `reason` | string | Present only on `refused`. |

`invitation` holds these members of the [invitation token](INVITATION_TOKEN.md), each where the token has it, under the token's own camelCase names:

- `expires`, `inviterRetainsFiles`, and `inviterSigningFingerprint`.
- `connectionEndpoint`: `channel`, and the locator members its channel admits -- `host`, `port`, `path`, `inboundPath`, `outboundPath`, an SFTP endpoint's `relayUrl`, and a WebRTC endpoint's `relay` with its `turn`, `stun`, `websocket`, and `registrar`.
- `linkageTerms`: every member of the linkage terms but the retired `version`, down to each key element's transform steps and their params.

The token's `sharedSecret`, `version`, and `about` are never in the line, and neither is a relay's `websocketExchangeId`.

Each string is the token's own, a transform param's keys included, neither escaped for display nor cut, so a supervisor reads back exactly what the invitation states; the text bound the invitation is read under bounds the line. The line is printable ASCII: it is written as JSON with every character outside printable ASCII as its `\uXXXX` escape, a control character or a bidi override included, so the line is safe on a terminal and parses back to the same strings. A supervisor that shows a string escapes it for display itself.

### Over a kept configuration

`keptConfiguration` is declared as `ReviewedKeptConfiguration` in `packages/cli-contract/src/invitationReview.ts`. Each member is what `accept` writes, or states before its prompt, over the same configuration and key:

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `secret` | string | `replaced` where the key holds a secret, which accepting replaces with the invitation's; `stored` where it holds none, so accepting stores the invitation's as the first. |
| `secretExpires` | optional string | When the secret accepting stores expires: the invitation's `expires`, or, for a replacement, sooner under `authentication.token_max_age_days`. Absent where it does not expire. |
| `partnerPinReplaced` | optional object | `pinned`, the `signing.partner_fingerprint` the configuration holds, and `invitation`, the invitation's different fingerprint, which accepting writes over it. |
| `partnerPinWritten` | optional string | The invitation's fingerprint, which accepting writes where the configuration pins none. |
| `recordsPartnerDeduplicate` | optional boolean | The `expected_partner_deduplicate` accepting writes, where it differs from the one the configuration records. |
| `invitationRelay` | optional string | `set` or `removed`: what becomes of a WebRTC configuration's `connection.invitation_relay`, where it changes. |
| `retainModeSettings` | optional array of strings | The `connection.options` retain-mode settings a replacement turns on, as the file spells each. |
| `keptSettings` | array of objects | Each connection setting the invitation names differently, which the configuration keeps: `setting` (`sftpServer`, `folder`, `sftpRelay`, or `coordinationServer`), `invitation`, and `kept`. A `coordinationServer` states host, port and path but no scheme, so it does not show that the configuration sets `secure: false`. |
| `allowedRelays` | optional array of strings | The configuration's `connection.allowed_relays`, absent where it sets none. |
| `relayAllowances` | optional array of objects | Beside `allowedRelays`: each TURN url and WebSocket relay url the invitation names, as `kind`, `url`, and `allowed`, whether `allowedRelays` lets a run use it. |
| `runRelays` | optional array of objects | The relays a run uses once the invitation is accepted, `allowedRelays` applied: the one TURN server it allocates on, then each WebSocket relay it dials ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)). Each has `kind` (`turn` or `websocket`), `url`, and `namedBy`: `configuration` for the configuration's own, `invitation` for one only the invitation names, and `both` for one each names. Where the run takes its TURN servers from a provider, `kind` is `turnProvider` and `provider`, as `connection.turn` spells it, takes the place of `url`. Neither a credential nor any other member of a `turn` entry is stated. Empty where the run uses no relay. The partner's computer can still use a relay not listed here. Absent for a configuration of another channel. Additive under the same schema version, so absent from the line of a version that does not state it. |
| `columnsSent` | optional array of strings | The columns the configuration's `metadata` sends. Absent where it declares no metadata, so the input file decides them. |
| `signing` | object | The configuration's own `signing.mode` and, where it names one, `identityFile`. |
| `setsCertificateSigning` | optional object | `identityFile`, the signing identity accepting turns `signing.mode: certificate` on with, and `fingerprint`, its fingerprint, where the invitation states the partner's fingerprint and an `--identity-file` that takes effect names it, or the configuration does not sign and an identity is found. |

Each string is the configuration's own or the invitation's, unescaped, as for `invitation`.

### Every exchange refused

`refusedRuns` is declared as `ReviewedRefusedRuns` in `packages/cli-contract/src/invitationReview.ts`. At least one of its two arrays is not empty:

| Member | Type | Meaning |
| ------ | ---- | ------- |
| `reasons` | array of strings | Why the terms exchange would refuse the invitation's own terms, whatever this party sets: neither party expects a result, or the legal agreement has expired. Each is the message the terms exchange gives. |
| `settings` | array of objects | Each `linkage_terms.output` setting of the kept configuration that does not agree with the invitation, as `setting`, its name in the file, `kept`, the file's value, and `required`, the invitation's. Empty with no kept configuration, and where the invitation gives neither party a result. |

### Refusal reasons

| Reason | The refusal |
| ------ | ----------- |
| `unreadable` | The `@path` file could not be read. |
| `empty` | The `@path` file holds only whitespace, or the text holds no link and nothing remains of it once every whitespace character is removed. |
| `noLink` | The text holds no link, and other text remains beside the invitation characters, the usual refusal of a file with no invitation in it. |
| `differentLinks` | The text holds two different accept links. |
| `cutOffLink` | The text holds an accept link with no invitation after its marker, or one whose invitation is cut short or changed, which the decode would refuse as `tooShort`, `notBase64Url`, or `checksumMismatch`. |
| `tooLong` | The text is longer than `MAX_RAW_INVITATION_LENGTH`, or the invitation is longer than an invitation can be. |
| `tooShort` | The invitation, given bare, is too short to hold its checksum. |
| `notBase64Url` | The invitation, given bare, is not base64url, such as one cut to a length no base64url text has. |
| `checksumMismatch` | The checksum of the invitation, given bare, does not match: it is damaged or cut short. |
| `notJson` | The checksum matches, and what it covers is not JSON. |
| `schema` | The invitation decodes, and the schema refuses it, a newer Alcove's invitation included. |
| `expired` | The invitation has expired. |
| `unusableSetting` | The invitation holds a setting no exchange can use, or a character its connection endpoint may not hold ([INVITATION_TOKEN.md](INVITATION_TOKEN.md#accepting)). Stderr names the setting. |
| `terms` | The terms describe an exchange that cannot run: a deduplicating match its strategy does not implement, or terms that are not valid linkage terms once mirrored for this party, with the output direction and payload columns swapped. |
| `keptConfiguration` | A configuration is at `--config-file`, and it or the key stored for it does not take the invitation as `accept` refuses it there: the configuration cannot be read, the key holds or held the invitation's secret, the invitation names another channel, its terms differ in more than `linkage_terms.output`, its terms cannot hold the configuration's own `linkage_terms.deduplicate`, the key file cannot be read, the signing identity accepting would sign with is refused, or the configuration signs with a key that cannot be read or is for a name other than the one `--identity` gives, or, without that flag, its `linkage_terms.identity`. Stderr names which. |
