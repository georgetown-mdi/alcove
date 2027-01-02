---
title: "Exchange reference"
---

# Exchange reference

This document is the field-level reference for Alcove exchange specifications. It covers every field of the four components - linkage terms, connection, metadata, and data standardization - with types, valid values, consistency rules, and examples. How the PSI protocol uses these parameters is in [PROTOCOL.md](spec/PROTOCOL.md), the threat model in [SECURITY_DESIGN.md](SECURITY_DESIGN.md), and the commands that read this file in [CLI.md](CLI.md).

<!-- Adding to this doc? Keep it conceptual and operational. Constant values, byte/wire
layouts, algorithm steps, and the rationale behind them belong in the spec tier: see
docs/spec/README.md, "Where does my content go?". -->

An exchange specification is a JSON or YAML document that describes one Alcove exchange between two parties. All three applications read the same one: the web application provides an editor for it, the console authors and runs one on the machine it is mounted on, and the CLI reads it as its configuration file. A file the web app writes for download is an ordinary `alcove.yaml` validated against the same schema, with no secret in it. What an application does with a setting it cannot run - hold it unchanged and say so, or refuse the file naming the setting, never drop it - is in [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md), "What a consumer does with a setting it cannot honor".

An exchange specification has four top-level components:

| Component | Required | Description |
|-----------|----------|-------------|
| `linkage_terms` | yes | What will be exchanged and how; verified by both parties |
| `connection` | yes | Where and how the exchange will take place |
| `metadata` | no | Descriptions of input fields and their roles |
| `standardization` | no | Data cleaning and standardizing transformations applied before linkage |

Beside them sit the optional top-level blocks [`authentication`](#authentication), [`signing`](#signing), [`key_store`](#key-store), [`retention_disposition`](#retention_disposition), [`include_own_columns`](#include_own_columns), [`include_matching_key`](#include_matching_key), [`allowed_blank_columns`](#allowed_blank_columns), [`csv_delimiter`](#csv_delimiter), [`format_version`](#format_version) and [`about`](#about), and the terms enforcement record [`expected_partner_deduplicate`](#expected_partner_deduplicate). A key the configuration schema does not read is rejected when the configuration is read, at any level: at the top level, and inside any block, such as `linkage_terms`, a `linkage_fields` entry, `connection` and its `server` and `options`, `metadata`, `standardization`, `authentication`, `signing`, and `key_store`, except the keys of `connection.provider_options`. The error names the key and the block holding it, and no exchange runs until it is corrected. `alcove invite`, `alcove terms update`, and `alcove record verify --config-file` read only the blocks they use, so a key outside those is refused by the file's next whole-file read (`alcove exchange`, `alcove terms apply`). What this means when a file written by a newer web application is loaded by an older CLI: [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md#what-an-older-cli-does-with-a-newer-file).

This document writes each key in snake_case. A key is also read in camelCase, so `key_store` and `keyStore` are the same block, except the keys of `connection.provider_options`, which are taken as written. `alcove check` refuses a file that writes one key both ways.

## File references

Credential and opaque string fields in `alcove.yaml` support `@`-file references: a value beginning with `@` is read from the file at the given path rather than used literally. A relative path is resolved against the folder holding the configuration, not the directory `alcove` runs in ([Local paths the file names](spec/EXCHANGE_FILE.md#local-paths-the-file-names) sets out every rule). For example, this reads `sftp.key` beside `alcove.yaml`:

```yaml
connection:
  server:
    password: "@sftp.key"
```

A file that cannot be read stops the load with an error naming the setting, the reference as written, and the absolute path tried; a `..` in a relative reference is kept in that path and resolved by the system. A reference beginning with a Windows drive, such as `@C:\secrets\pw`, is refused on Linux and macOS, and a drive-relative or root-relative one on Windows ([Forms refused](spec/EXCHANGE_FILE.md#forms-refused)). Where the working directory holds a different file at a relative reference's path, the command reads the one beside the configuration and warns, naming both files. A command such as `alcove config set` that saves a reference you typed decides by where the file is, links followed, not by the text ([What a writer saves](spec/EXCHANGE_FILE.md#what-a-writer-saves)). A file inside the configuration's folder is saved relative to it: as typed when the command runs in that folder, and otherwise in your own words below the folder, any `..` kept. A path typed in the folder that goes up out of it and back in by the folder's name, such as `@../cfg/pw` in `cfg`, is kept, and the command warns that it is not found once the folder is renamed or mounted under another name. A file outside the folder is saved as an absolute path, an absolute or `~/` one as typed, and the command warns that the configuration is then not portable, whichever folder it runs in.

Only the fields marked "`@`-file recommended" in their descriptions, together with the opaque `connection.provider_options` map, support this convention. Any other field is not treated as an `@`-file reference: a free-text field such as `linkage_terms.identity` or `retention_disposition`, or a local-path field such as `signing.identity_file`, keeps a leading `@` as a literal character rather than reading it as a file path.

---

## Linkage terms

Linkage terms are verified by both parties at the start of every exchange. After authentication, both parties swap their terms; if any fields are inconsistent, the exchange is cancelled. A difference in a field marked as "soft" (only `date`) is stated as information rather than refused, and the exchange continues: neither party's `date` is rewritten and no updated terms are written. Each exchange record holds both parties' terms as each sent them, so it records both dates.

The document's four free-text fields - [`identity`](#linkage_termsidentity), the legal agreement's [`purpose`](#linkage_termslegal_agreement), a payload column's [`description`](#linkage_termspayload), and each [constraint `exclude`](#constraints) value - are single-line values capped at 1024 characters, and none may contain a control character: a NUL, an ESC, a tab, or a line break is refused when the terms are read, whichever side authored them. Letters outside ASCII are untouched.

The identities, the purpose, and the payload column descriptions are also written verbatim into both parties' [exchange records](spec/EXCHANGE_RECORD.md), so they also refuse the nine Unicode text-direction formatting characters - the embeddings, overrides, and isolates of Unicode UAX #9. The implicit direction marks `U+200E`, `U+200F`, and `U+061C` stay admitted. An `exclude` value reaches no record and keeps the nine.

The document's names take a rule of their own, inside their 256-character cap: a linkage field, key, or element `name`, an element's `field` or `swap` reference, a [transform step's](#transform-steps) `function` name and each of its `params` keys, a [payload column's](#linkage_termspayload) `name`, and the legal agreement's [`reference`](#linkage_termslegal_agreement) may hold neither a control character nor one of the nine text-direction formatting characters. Letters in any script are untouched. Alcove removes those same characters from your own CSV column headers when it reads the file (see [CSV header sanitation](spec/PARSED_INPUT_BOUNDS.md#csv-header-sanitation-at-ingestion)), so a header and a terms name agree. The [`metadata`](#input-metadata) block's column `name` takes the same rule.

Two kinds of value are held to their length caps alone: the string values of a transform step's `params` - a regex pattern, a replacement, a delimiter, a default - at 1000 characters each, and a name constraint's [`allowed_characters`](#constraints) class, at 256. A `params` key takes the name rule. Alcove escapes control characters in these values wherever it displays them.

### The built-in rules

A quick exchange, an invitation the web app creates from its defaults, and the template `alcove init` writes all fill in their linkage fields and keys from the product's built-in rules. The web app's Advanced invite path also starts from them.

The built-in rules have two parts:

- The linkage **fields**: eleven PII elements, `ssn`, `ssn4`, `first_name`, `last_name`, `date_of_birth`, `phone_number`, `email_address`, `zip_code`, `state`, `county`, and `street_number`, each in its standardized form and with the constraints it holds.
- The linkage **keys**: the rules of the [linkage rule catalog](notes/linkage-rule-catalog.md), each in one of two bands, applied in the catalog's order: the highest-precision rules, then the rules broader matching adds.

What the built-in rules do and do not cover:

- They cover the linkage **fields** (with their constraints) and the linkage **keys** (with their bands, and their order, which is the order they are applied in), and nothing else. `identity`, `date`, `algorithm`, `linkage_strategy`, `output`, and `deduplicate` are each party's own choice.
- A run matches on a **subset** of the built-in keys, never on an addition to them: the keys of the built-in rules chosen, less any key that matches on a field no column of your input file can supply. The terms document that travels with the exchange records exactly which keys ran, and is the authoritative account of any one exchange.
- Both parties' keys must match key for key. A quick exchange between two files where only one supplies a column a selected key needs, such as a ZIP code, stops before any data moves, naming the keys only one side declares. Remove the column from the file that has it, or agree on terms through an invitation.

The terms do not name the built-in rules; they hold the fields and keys themselves. Where the agreed keys are exactly the "highest precision" or "broader matching" keys, in their order, and the fields those keys read are the built-in fields, the accepting party's terms review says so, worked out from the keys and fields themselves.

Five of the rules broader matching adds match a name with a phone number or an email address and no date of birth: `LN + FN + PHONE`, `PHONE + soundex(LN) + FN`, `FN + PHONE`, `LN + FN + EMAIL`, and `EMAIL + soundex(LN) + FN`. Each matches only where one of the two records has no valid date of birth ([Keys that run only where a field is missing](#keys-that-run-only-where-a-field-is-missing)), so a file with no date-of-birth column still matches through them.

Every built-in rule on the whole first name, such as `LN + FN + DOB`, matches only a first name of at least two letters: each drops a one-letter first name with a [`filter_regex`](#string-transformation) step on its first-name element (see [`first_name`](spec/DEFAULT_STANDARDIZATION.md#first_name)). A record holding only an initial matches through the rules on part of the first name, such as `SSN + LN + FN1`.

#### Choosing the built-in rules

Each rule is in one of two bands: the highest-precision rules, and the others. The evidence placing each rule is in the [linkage rule catalog](notes/linkage-rule-catalog.md#bands). There are two choices, each selecting rules in the catalog's order:

- **Highest precision**: selects the highest-precision rules.
- **Broader matching**: selects them all, the highest-precision rules first.

No configuration key sets the choice; it decides which keys are written into the terms. It does not travel: the terms hold the keys selected. Where each path takes it from:

- A quick exchange and `alcove init` write the keys for broader matching. In a configuration `alcove init` wrote, its comments beside `linkage_keys` list the keys to delete to run only the highest-precision rules or to leave out the rules marked less certain.
- The invitation editor of the web app and the console starts at the same choice and offers both on Customize > Matching keys; Review & create names the choice the keys were drawn with ([Choosing the matching keys](WEB_APP.md#choosing-the-matching-keys)).
- The display a run shows before it connects lists the keys selected, and on a quick exchange names the selection ([What the run shows before it starts](CLI.md#what-the-run-shows-before-it-starts)).

#### Rules marked less certain

Three of the rules broader matching adds match on a name and a date of birth with nothing else: as written, with the names swapped, or on one part of a compound last name. These are less reliable the more people the two files cover; a file of one age group, such as one school class, counts as covering many people. Broader matching selects them with the rest.

- Every list of keys marks them `(less certain)`: Matching keys and the acceptance screen in the web app and the console, the quick exchange confirm step, the CLI's acceptance and `alcove terms apply` displays, and the display a run shows before it starts. The CLI prints the explanation once under the key list, labeled `why keys are marked less certain:`.
- Any key built only from first name, last name, and date of birth fields is marked, including one written by hand. A key with any other field is not marked, and the mark rates no other key.
- To leave them out:
  - On Matching keys, turn off a key's checkbox. For an exchange saved in the web app, choose **Change columns and keys** on its page, turn them off under **Matching keys**, save, and send the update to your partner. On the console, for a configuration you opened, turn off their checkboxes, choose **Save and make a terms update** on the review step, and send the update to your partner.
  - A quick exchange always uses them. Set the exchange up with an invitation instead: in the console, turn them off on Customize > Matching keys; on the command line, write a configuration with `alcove init URL INPUT_FILE`, delete them from `linkage_keys`, and run `alcove invite` and `alcove accept`.
  - In a configuration `alcove init` wrote, delete them from `linkage_keys` before an invitation is made from it. Once the configuration serves a partnership, delete them, run `alcove terms update`, and have your partner apply the file it saves with `alcove terms apply "@<file>"`, or `alcove apply "@<file>"` on Alcove 0.9.0-beta.1 ([Changing the terms of an established partnership](CLI.md#changing-the-terms-of-an-established-partnership)).
  - An accepting party takes the invitation's keys whole, so it asks its partner for an invitation without them, and does not apply a terms update that contains them.

#### Keys on one field

A key on one field is one whose fields read one input column under the default binding, the column each field reads when no `standardization` names one. That is the same field (one element, or one field repeated under an alias with different cleaning), two fields of one type, such as two `date_of_birth` fields, or a field and one derived from its type, such as `ssn` and `ssn4`. Such a key lets a partner fill its input with guessed values of that column, such as every date of birth in a range, and learn which of them your file holds ([Threat model](SECURITY_DESIGN.md#threat-model)). No built-in rule uses one field; a key written by hand can.

- Matching keys and the acceptance screen in the web app and the console, the expert key editor, and the CLI's `alcove accept`, `alcove terms apply`, `alcove invite`, and `alcove exchange` displays show a one-line note under each such key, including a key just added in the editor. The CLI prints it as a warning.
- The note starts "Uses one field" for a key whose elements name one field, however often. It starts "May use one field" for a key naming two or more fields, such as `ssn` and `ssn4`, since your own `standardization` can bind them to different columns. On the acceptance screen the note under a key is those words alone, and the line outside the key list states what the key lets your partner learn; that line says "may use" when any such key does.
- The CLI's acceptance and `alcove terms apply` displays print how to leave such keys out once under the key list, labeled `keys on one field:`, or in the less certain explanation when every such key is also less certain. The disclosure `alcove exchange` prints for your own configuration and the key list `alcove invite` prints show the warning without the `keys on one field:` line. A lone first name, last name, or date of birth is also marked `(less certain)`.
- A key whose fields your own `standardization` binds to different columns still shows the note.
- A key whose fields only your own `standardization` binds to one column does not show it.
- The note never stops an exchange, and no run checks the size of either input.
- An accepting party asks its partner for an invitation without the key, and does not apply a terms update that contains it.

A `zip` column must hold the ZIP code of the person's own address. A site's or agency's ZIP code, and likewise a staff or agency phone number, matches unrelated people served at that site. Give such a column `role: ignored` in `metadata`; in a quick exchange, which has no `metadata` block, remove it from the file: a renamed header is sent to your partner.

The built-in keys' validation, the criticisms recorded against them, and what a quick exchange rests on are in [default-linkage-rule-set.md](notes/default-linkage-rule-set.md).

### `linkage_terms.version`

*Type:* string  
*Required:* no  
*Consistency:* none

Retired. Alcove does not write it and never compares it, so two parties' terms agree whatever each states here. Older terms may state it, such as `version: 1.0.0`. Alcove accepts them. Leave it out of new terms.

### `linkage_terms.identity`

*Type:* string  
*Required:* no, except under [`signing.mode: certificate`](#signingmode)  
*Consistency:* none

A free-text string identifying the party holding these terms. It is self-asserted: the protocol does nothing to vouch for it. It is recorded, with the partner's, in the unsigned self-attested exchange record every exchange that disclosed produces (see [Exchange record format](spec/EXCHANGE_RECORD.md)), as an unverified label. Common contents are name, organization, and contact information.

The placeholder [`alcove init`](CLI.md#initialization) writes into a fresh template is not a label: a command that reads a label refuses that exact value, in the field or on `--identity`, as it refuses none at all (see [Configuration](CLI.md#configuration)).

Omit the field to run unnamed. Alcove supplies no label of its own, the record omits its field, and every surface that shows a party name shows an absence marker. Present, the value must be non-empty and within the length cap; an empty string is refused. [`alcove invite`](CLI.md#offline-invitation) and [`alcove accept`](CLI.md#offline-acceptance) require a name, so a configuration written by an acceptance always holds one.

Under [`signing.mode: certificate`](#signingmode) both parties must be named, and the identity must match the one bound into the party's signing certificate, or the partner rejects the receipt. A run with signing configured is refused before it starts (exit 64) when this party is unnamed, and at terms agreement, before this party sends any linkage key or payload, when the partner is. [`alcove signing fingerprint`](CLI.md#signing-key-fingerprint) warns on a mismatch, and [`alcove exchange`](CLI.md#signing-key-and-the-agreed-terms) refuses the run before any credential, terms, or data are sent. See [Signing](#signing).

```yaml
linkage_terms:
  identity: "Jane Smith, Agency A, jsmith@agency-a.gov"
```

### `linkage_terms.date`

*Type:* ISO 8601 date string  
*Required:* yes  
*Consistency:* soft

Date these linkage terms were last modified. A mismatch does not stop a run. Every run until the dates agree says that one party may have an older copy: the command line in its log, the web app and the console as information on the run's page, and a scheduled web run in the diagnostic log.

### `linkage_terms.algorithm`

*Type:* enum: `psi` | `psi-c`  
*Required:* yes  
*Consistency:* mandatory

- `psi` -- reveals the intersection (matched records and their identifiers). Intended for operational data exchange.
- `psi-c` -- **Count only** in the apps. Reveals only the cardinality of the intersection (how many records match). Intended only for research.

A count-only exchange runs every agreed key in order and counts each matched record once, so the count is the number of links a `psi` exchange over the same keys and data would make, with one difference: a key value two or more records in one party's file share is set aside for the whole file under `psi-c`, while `psi` sets it aside only while two or more of the records holding it are still unmatched. Where that applies, the two counts can differ. A key that tries several candidate values for each record -- a `split_on` step in a key element, `generate_fuzzy_comparisons`, or `swap` -- is counted as `psi` pairs its records, each record sending the same number of encrypted values for the key whatever its own data holds. Terms declaring `single-pass` run the same rounds. What the party computing the count learns beside it, and what a partner choosing its own records can learn, is in [Count-only exchanges](SECURITY_DESIGN.md#count-only-exchanges).

`psi-c` narrows what the rest of the document may say. Terms setting it are refused, naming what to change, when they declare any of:

- `deduplicate: true`;
- payload in either direction -- a non-empty `payload.send` or `payload.receive`, or [input metadata](#input-metadata) that would transmit a column (`is_payload: true` on a column whose `role` is not `ignored`);
- a fan-out step in a party's own `standardization`, refused when that party prepares its data (stated below).

The refusal happens where the terms are authored, where an invitation over them is created, and where a received invitation is parsed or accepted. It is never resolved by narrowing the document to the count-only shape or by running it as `psi`; the reasoning is in [PSI_C.md](spec/PSI_C.md#psi-c). None of this constrains `psi` terms.

A `split_on` step in a party's own `standardization` is refused under `psi-c` when that party prepares its data, naming the step and the output it cleans: the terms do not state how many parts it adds to each record, so no width covers it. Remove that step, and to match on the parts, add it to the `transform` of the linkage key elements that read that field; or set the algorithm to `psi`.

### `linkage_terms.linkage_strategy`

*Type:* enum: `cascade` | `single-pass`  
*Required:* yes (defaults to `cascade` when omitted)  
*Consistency:* mandatory

How the agreed linkage keys are matched, shown to people as **How keys are tried**. Both strategies produce the same association table; they differ in how the per-key matching is sequenced on the wire, and in what one party discloses to the other.

- `cascade` -- **One key at a time**, the default. Matches the keys one at a time, in order; each round excludes the records an earlier key matched. Round trips grow with the number of keys.
- `single-pass` -- **All keys at once**. Batches every key into one exchange and has the receiver reconstruct the cascade locally, so the round-trip count does not grow with the keys; suited to a high-latency channel (`filedrop` or `sftp`). It has a tighter scale ceiling than `cascade`; an exchange above it aborts on both parties with guidance (reduce the record count or split the dataset; fewer keys takes new terms). With a browser party the ceiling is 8,388,608 value slots a party, its effective key count times its record count. Where `cascade` would fit, the guidance also suggests agreeing on new terms with it, which finds the same matches in more round trips; the run never switches by itself. Between two command-line parties over WebRTC there is no such ceiling: once the record counts are exchanged, a party that may need more memory than it has warns and goes on, and can stop later in the run; both parties need a version that sends a large single-pass message in parts. Between them over `filedrop` or `sftp` the ceiling is the most distinct linkage key values one set can hold, which a run checks before masking, and, unless it is a quick exchange, what one encrypted message holds, which it learns only after masking; both parties need a version with this rule, or on a quick exchange an earlier version refuses without telling its partner, which waits out its inactivity timeout, one hour by default.

Under `single-pass` the receiver learns the sender's full per-key duplicate structure, so it sees matches on less precise keys the cascade would have discarded; the emitted result is identical. Both parties must agree on the value or the exchange aborts. The wire shape and disclosure: [PROTOCOL.md](spec/PROTOCOL.md#linkage-strategies-cascade-and-single-pass); the ceiling: [SINGLE_PASS_CEILING.md](spec/SINGLE_PASS_CEILING.md#the-single-pass-dataset-ceiling-receiver-memory-and-masking-compute).

Both strategies match on the several values a `split_on` produces, and on the several a `generate_fuzzy_comparisons` produces, reaching the same table on the same rows (see [Fan-out (multi-value fields)](#fan-out-multi-value-fields)). The count-only algorithm counts them under either strategy ([`linkage_terms.algorithm`](#linkage_termsalgorithm)). A both-sided `deduplicate` matches them under either strategy, grouping the records a key's several values reach (see [Deduplicating matches](#linkage_termsdeduplicate)).

### `linkage_terms.output`

*Type:* object  
*Required:* yes  
*Consistency:* mandatory

```yaml
linkage_terms:
  output:
    expects_output: true       # this party expects to receive the result
    share_with_partner: false  # the other party expects to receive the result
```

If `share_with_partner` is `true`, the other party's terms must also have `expects_output: true`; a mismatch aborts the exchange.

`expects_output` must be `true` if this party's `deduplicate` is `true`.

PSI roles (sender / receiver) are derived from `output` after the terms exchange. Both parties send their record counts in the terms exchange -- including when only one party has `expects_output: true` -- so each party's row count is put on the wire in every case, with no separate count round-trip. If exactly one party has `expects_output: true`, that party becomes the PSI receiver regardless of the counts. If both parties have `expects_output: true`, the party with the smaller dataset becomes the receiver -- a work-minimizing assignment derived in [`docs/spec/TERMS_EXCHANGE.md`](spec/TERMS_EXCHANGE.md#role-resolution-and-work-minimization). At equal sizes on `sftp` and `filedrop`, the party whose [`identity`](#linkage_termsidentity) sorts first becomes the receiver, and the initiator does where the two names are equal or either is unset; on `webrtc` the initiator does.

### `linkage_terms.deduplicate`

*Type:* boolean
*Required:* yes  
*Consistency:* none

Whether to deduplicate the inputs of the party holding these terms. `true` says that several of THIS party's records may be matched to the same partner record: the declaring party is the "many" side, and it groups its own inputs by the partner's data. Each party decides its own value; the two need not agree, and the pair decides the exchange's cardinality (`false`/`false` matches one-to-one, `true`/`false` many-to-one, `true`/`true` many-to-many). The procedure each cardinality runs, and the additional disclosure a deduplicating match makes, are in [`docs/spec/DEDUPLICATING_MATCHES.md`](spec/DEDUPLICATING_MATCHES.md#deduplicating-cardinalities-many-to-x-matching).

> **Strategies:** many-to-one and many-to-many run under either [linkage strategy](#linkage_termslinkage_strategy), settled at the terms exchange after each party's record count is disclosed and before any linkage-key or payload data moves. Under `single-pass` the receiver resolves the pairing and reports the cluster diagnostic below; its partner receives the pairs alone.
>
> **Candidate sets:** a [`split_on`](#fan-out-multi-value-fields) or a [`generate_fuzzy_comparisons`](#element-fields) expansion runs under a both-sided match with either strategy, and its clusters may join records that matched on different values of one key ([the entity closure](spec/DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure)). [The built-in rules](#the-built-in-rules) declare both. How to author a template that declares both: [Fan-out with `deduplicate`](#fan-out-with-deduplicate).
>
> **The result:** the result file holds one row per matched pair under every cardinality. Where both parties group, the pairs resolve into [entity clusters](spec/DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure): a cluster formed on one matched value writes `m * n` rows for `m` of your records and `n` of your partner's, and one joined through a record that matched on several values writes one row per pair that matched. No column marks a cluster's boundary; a reader computes clusters from the pairs, and both parties compute the same ones.
>
> **What the run reports:** once the terms are agreed on, the run states your own `deduplicate`, the value your partner presented, and the resolved cardinality: in the CLI log at `info`, its default level, and on the web app's running screen until the run completes. The console shows your own value where you agree to the exchange. Your [exchange record](spec/EXCHANGE_RECORD.md#the-resolved-matching) holds the same three on every run. A run that resolves to a deduplicating cardinality also raises a notice of what that means for the result, following the agreed [`output`](#linkage_termsoutput): on the CLI's machine-interface warning stream, among the web app's run notices (in the diagnostic log for an unattended scheduled run), and among the console's run warnings. A both-sided run whose two declared record counts project a pair table past the advisory bound adds an advisory naming the projection and each side's contribution; the bound is in [DEDUPLICATING_MATCHES.md](spec/DEDUPLICATING_MATCHES.md#deriving-one-table-from-the-exchanged-association-maps). Neither notice stops the run.
>
> **Where each party's value comes from:** an invitation holds the inviting party's `deduplicate` and nothing more.
>
> - **Accepting an invitation:** for any invitation shape but count-only, the web accept screen offers the accepting party a control for its own value, defaulting to `false`, and the consent display states both values and what the pair discloses. `alcove accept` takes it as [`--deduplicate`](CLI.md#what-the-display-shows-in-order), off by default, so without it an accepted deduplicating invitation runs many-to-one with the inviting party as the "many" side. The console's accept screen passes its control's value as that flag.
> - **A quick exchange:** each side declares its own value with [`--deduplicate`](CLI.md#quick-exchange), off by default, and the pair is settled at the terms exchange. The console's quick exchange offers the same value on its confirm step and passes it to the recurring-run hand-off as `--deduplicate`.
> - **The inviting party's side** is held to what its invitation declared: an acceptance records that value in [`expected_partner_deduplicate`](#expected_partner_deduplicate), and a partner presenting a different one at the run is refused before any key or payload moves.
> - **Two parties that each authored their own configuration file** have no such declaration between them, and that pair runs as written.
> - **An accepting party whose configuration was kept** groups its own records by declaring `deduplicate: true` in its own configuration file; where both files declare it, the exchange is many-to-many. Nothing records an inviting party's expectation of its partner's value, so this is not refused.

```yaml
linkage_terms:
  deduplicate: false
```

A party declaring `true` must have `expects_output: true`; the cross-party `output` consistency check enforces this, so no separate check applies to this field.

The partner may still have `expects_output: false`. Then the deduplicating party alone resolves the match and applies the uniqueness rule the partner would otherwise have applied, so each of its own records is still matched to at most one partner record (see [`docs/spec/DEDUPLICATING_MATCHES.md`](spec/DEDUPLICATING_MATCHES.md#deduplicating-cardinalities-many-to-x-matching)). Two parties both declaring `true` both receive the result.

#### Choosing linkage keys for a both-sided match

A cluster is the set of records joined by the values they shared under one linkage key, so a key that is not near-unique where it is present groups records that are not one individual. The rules for authoring [`linkage_keys`](#linkage_termslinkage_keys) under a both-sided match are in [`docs/spec/DEDUPLICATING_MATCHES.md`](spec/DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure).

A both-sided run reports how many clusters it formed, over how many records of each party, and for each cluster size the number of distinct matched values that formed it: `alcove exchange` on its report after the run, the browser on the completion panel. Clusters almost all one-to-one mean the match was close to one-to-one; a cluster far larger than the rest formed on a single value is a key that named a group rather than a person; one formed on several values was chained by a record that matched on more than one value of a key. Nothing is asked of your partner for this report, and nothing refuses on it. Under [`single-pass`](#linkage_termslinkage_strategy) only the receiver gets the report; its partner can group the result file's pairs but not count the values, which the result file does not hold.

### `expected_partner_deduplicate`

*Type:* boolean
*Required:* no
*Consistency:* none (a local record, never exchanged)

A top-level key of `alcove.yaml`, a sibling of `linkage_terms`: the [`deduplicate`](#linkage_termsdeduplicate) an accepted invitation declared for the *inviting* party's own side. An exchange run from this file refuses a partner presenting any other value at the terms exchange, before any key or payload moves. Every accept path records it: `alcove accept`, online and offline, and the browser's managed and console flows.

`linkage_terms.deduplicate` beside it is *your own* side, taken from your own app's control where it offers one and `false` otherwise, so the two may differ. The run reads the binding only from this key.

Omit it for an exchange you and your partner each authored from your own configuration files: an absent key holds the partner to nothing. Do not add one by hand: it records what an invitation stated, and a value you chose would abort a correct exchange.

```yaml
linkage_terms:
  deduplicate: false

expected_partner_deduplicate: true
```

### `linkage_terms.linkage_fields`

*Type:* array  
*Required:* yes  
*Consistency:* mandatory

The linkage fields define the standardized form of each PII element that participates in linkage. Each field has a name, a semantic type, and optional constraints. The name is a unique identifier used by linkage key elements and data standardizing transformations.

Constraints are not enforced by the application: they are standards both parties commit to meeting when preparing their data. The application reports when a value violates a constraint it can test at the value level (`exclude`, `allowed_characters`, and `valid_only`), but never transforms the data to satisfy it. `affixes_allowed` has no value-level test, so it is never checked and never reported.

Social Security Numbers must be formatted as `XXXXXXXXX` (nine-character numeric string, no dashes). Dates of birth must be formatted as `YYYYMMDD`. Converting raw input to these formats is the responsibility of each party's data standardization.

```yaml
linkage_terms:
  linkage_fields:
    - name: ssn
      type: ssn
      constraints:
        valid_only: true
        exclude:
          - "123456789"
          - "111111111"
    - name: ssn4
      type: ssn4
    - name: first_name
      type: first_name
      constraints:
        affixes_allowed: false
        allowed_characters: 'A-Z '
    - name: first_name_raw
      type: first_name
    - name: last_name
      type: last_name
      constraints:
        affixes_allowed: false
        allowed_characters: 'A-Z '
    - name: date_of_birth
      type: date_of_birth
```

#### Fields fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | yes | Identifier referenced by linkage key elements and standardization outputs. Your partner sees it for a [`common_id`](#semantic-types) field |
| `type` | string | yes | The type of PII this field represents (see [Semantic types](#semantic-types)) |
| `constraints` | object | no | Data standards both parties commit to meeting when preparing this field |

#### Semantic types

| Value | Description |
|-------|-------------|
| `ssn` | Social Security Number (9-character string) |
| `ssn4` | Last four digits of SSN; distinct from `ssn` because some parties only possess the last four digits |
| `common_id` | An ID both parties hold for the same person, such as a program or member number; canonical form is its letters and digits in uppercase |
| `first_name` | Given name |
| `last_name` | Family name |
| `date_of_birth` | Date of birth |
| `phone_number` | Phone number |
| `email_address` | Email address |
| `street_number` | House number of a street address; canonical form is the leading digits with no leading zero |
| `street_name` | Name of the street in a street address, without the house number or unit; canonical form is uppercase with punctuation removed and the suffix and directionals in their USPS forms |
| `unit` | Apartment, suite, or other unit of a street address; canonical form is the unit's identifier, uppercase with punctuation removed, or a designator that needs none, such as `REAR` |
| `city` | City name; canonical form is uppercase with punctuation removed |
| `zip_code` | US ZIP code; canonical form is 5 digits, zero-padded |
| `state` | US state, District of Columbia, or inhabited territory; canonical form is the two-letter USPS code |
| `county` | County name; canonical form is uppercase with the word `COUNTY` and punctuation removed |
| `identifier` | Column that indexes a party's own records; never matchable |
| `other` | A column whose PII type is none of the above |

The first fifteen values are the complete type set for a `linkage_fields[].type`. `identifier` and `other` are valid only for a `metadata[].type`: inference assigns `identifier` to an `id`, `identifier`, listed id name (such as `MRN` or `CaseID`), `_id`-suffixed, or record-number column, `Common ID` and `Medicaid ID` excepted (see the table under [Input metadata](#input-metadata)), and `other` is the type of a declared column with no linkage type. A `linkage_fields[].type` set to either is rejected.

The column names each type is inferred from are in [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#type-inference-from-column-names), and the cleaning steps for each type in [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#per-type-pipelines). An inferred column of any type below is not sent as payload unless you mark it so.
- **`street_number`** is inferred only from a number-named column (`street_number`, `house_number`, `address_number` and their short spellings), not from an address-line column such as `address`, `street_address`, or `address1`, which a quick exchange holds back; to match on the number such a column starts with, type it `street_number` in your `metadata`. The value is cleaned to the number it starts with, so `123 Main St Apt 4` and `123` both match as `123`, and a value that does not start with a digit is dropped. Its built-in key is `LN + FN + DOB + street number + ZIP5`. The column must hold each person's own address, never that of a site that serves them ([rules for leading zeros, ranges, and fractions](spec/DEFAULT_STANDARDIZATION.md#street_number)).
- **`street_name`**, **`unit`**, and **`city`** are inferred from `street_name`; `unit`, `unit_number`, `apartment`, or `apt`; and `city` or `city_name`. A `street` or `address2` column is not inferred; type it in your `metadata` to match on it. None of the three has a built-in key. Each value is cleaned to uppercase with single spaces and no punctuation, so `St. Mary's Rd` and `ST MARYS RD` match; a street name's suffix and directionals take their USPS Publication 28 forms, so `North Main Street` and `N Main St` match; a unit keeps only its identifier, so `Apt 4B`, `Unit 4B`, `#4B`, and `4B` match, while `Rear` or `Basement` keeps its designator. A blank or all-punctuation value, `Unknown`, `Unk`, or `None`, and a unit of `N/A`, are dropped. A city name is not abbreviated or expanded: `St Louis` and `Saint Louis` do not match ([cleaning steps](spec/DEFAULT_STANDARDIZATION.md#street_name)).
- **`zip_code`** is inferred from `zip` and its spellings. Its built-in keys each put it beside a name and a date of birth. A key element can match on the three-digit ZIP area with the [`zip3`](#string-transformation) transform: `02139` matches as `021`, as the built-in rule `LN + FN + DOB + ZIP3` does.
- **`state`** is inferred from `state`, `state_code`, or `state_name`, and **`county`** from `county` or `county_name` (the no-separator spellings too). Their built-in keys are `LN + FN + DOB + STATE` and `LN + FN + DOB + COUNTY`; the county key is selected for any pair of files ([Choosing the built-in rules](#choosing-the-built-in-rules)), and the state key runs first where a file has both. A state is cleaned to its two-letter code from the full name or the code, and any other value is dropped. A county name is cleaned to uppercase with the word `COUNTY` and punctuation removed.
- **`common_id`**, shown as "Common ID", is for an ID number both parties hold for the same person, such as a `member_number` or `program_number` issued by a third party. It is inferred only from a column named `Common ID`, `CIN`, or `Medicaid ID`. For any other column, type it `common_id` in your `metadata`, or choose Common ID for it in the web app. Your partner sees the [linkage field's `name`](#linkage_termslinkage_fields) beside "Common ID" when it reviews the terms, so give it one that says which ID is meant; in the web app you set it under the column. You can match on as many as you like, each its own linkage field with its own column. With several such fields or columns, the type does not say which goes with which, so name each field's column in your [`standardization`](#data-standardizing-transformations); in the web app each column you set to Common ID is its own field, and a person accepting chooses the column for each. When it is your file's only ID column and no key matches on it, it is your record identifier, and is still not sent. To make it your record identifier in place of another ID column, add a [`metadata`](#input-metadata) block that lists every column the exchange uses and gives `role: identifier` to that one alone. The value is cleaned to its letters and digits in uppercase, so `ab-12 34` and `AB1234` match; leading zeros are kept, and a blank or all-punctuation value is dropped. A step for one ID's own format is yours to add, and your partner must add the same one ([cleaning steps](spec/DEFAULT_STANDARDIZATION.md#common_id)). No built-in key uses it: build keys that pair it with name or date-of-birth fields, such as the ID with the last name. A file, invitation, or terms update holding this type is written at a format version that an older Alcove refuses, asking to update.

#### Constraints

| Field | Type | Applies to | Description |
|-------|------|------------|-------------|
| `valid_only` | boolean | `ssn`, `ssn4` | Data must conform to Social Security Administration [rules](https://www.ssa.gov/kc/SSAFactSheet--IssuingSSNs.pdf) for valid SSNs |
| `valid_only` | boolean | `date_of_birth` | Must be a valid date |
| `exclude` | array of strings | any | Values that must not appear in the data; useful for filtering placeholder values such as `123456789` and `111111111` for SSNs |
| `allowed_characters` | string | name fields | Regex character class; characters outside it must have been removed |
| `affixes_allowed` | boolean | name fields | If false, honorifics (Mr., Dr., etc.) and suffixes (Jr., III, etc.) are expected to have been removed |

The table above is the complete set of constraints. A constraint not listed for a given semantic type, such as `allowed_characters` on an `ssn` field, is refused as an unrecognized key in your own configuration, like any other key the schema does not read. In a partner's terms it is dropped.

---

### `linkage_terms.linkage_keys`

*Type:* array  
*Required:* yes  
*Consistency:* mandatory

An ordered list of linkage keys applied in sequence, in the order listed. Each round of the PSI protocol matches only records not yet resolved in a prior round. Each element references a linkage field by name and may optionally specify transformations applied to that field's canonical value before it is concatenated into the key.

The name of each linkage key must be unique. The elements within any linkage must either reference a unique linkage field or have an alias that is unique. Each element's `field` must name a declared linkage field (a `name` from `linkage_terms.linkage_fields`); a key that references an undeclared field is rejected when the terms are decoded, rather than silently collapsing to an empty key at exchange time.

```yaml
linkage_terms:
  linkage_keys:
    - name: "SSN4 + Last Name + DOB"
      elements:
        - field: ssn4
        - field: last_name
        - field: date_of_birth
    - name: "SSN + Last Name (4) + First Initial"
      elements:
        - field: ssn
        - field: last_name
          transform:
            - function: substring
              params:
                start: 1
                length: 4
        - field: first_name
          transform:
            - function: substring
              params:
                start: 1
                length: 1
    - name: "SSN, all two-digit transpositions"
      elements:
        - field: ssn
          transform:
            - function: substring
              params:
                start: 1
                length: 9
          generate_fuzzy_comparisons: transpositions
```

#### Key fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | yes | Human-readable name for this key |
| `elements` | array | yes | Data elements combined to form the key |
| `swap` | array | no | An array of two field names (or element `name` values) whose values both parties place in sorted order for this key (see below) |
| `condition` | object | no | `missing_field`: the name of a `date_of_birth` linkage field. The key then matches only pairs where one side's record has no valid value for that field ([Keys that run only where a field is missing](#keys-that-run-only-where-a-field-is-missing)) |

#### Element fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `field` | string | yes | Name of a linkage field from `linkage_terms.linkage_fields` |
| `name` | string | no | Optional alias for this element; used when the same field appears more than once in a key, or as the target of a `swap` |
| `transform` | array | no | Sequence of transformation steps applied to the canonical field value before concatenation into the key |
| `generate_fuzzy_comparisons` | string | no | Method for generating additional values for fuzzy matching, applied after any transformation: `transpositions` generates every two-position transposition of the value (all pairs of positions, not adjacent ones alone); `edit_distances` generates all single-character deletions, matching values within one edit distance; `adjacent_years` generates dates +/- 1 year from the input; `adjacent_days` generates the day before and the day after, across month and year ends and February 29; `day_month_swaps` generates the date with its day and month exchanged, where that is a real calendar date |

**Cost toward the `single-pass` ceiling.** An element declaring an expansion costs the candidate values it can reach toward the [`single-pass`](#linkage_termslinkage_strategy) dataset ceiling, in place of 1. The count follows the width the element's own `transform` bounds its value to: a `substring` to 10 characters costs 11 for `edit_distances` and 46 for `transpositions`; an element whose transforms bound no width costs the full 128-character expansion limit (129 for `edit_distances`) and exceeds the per-key ceiling on its own. `adjacent_years` and `adjacent_days` cost 3 and `day_month_swaps` 2, whatever the width. Bound the element with a transform that fixes its width - a `substring` to a length, a `phonetic` code, a `parse_date` layout. The arithmetic is in [FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#the-width-bound-a-per-key-candidate-cap-the-terms-declare).

**Bounding a `transpositions` element.** Its count grows with the square of the width. An element declaring `transpositions` must bound its value with a width-fixing transform; terms whose element bounds none are refused before the exchange runs. The widest width allowed, alone or with two stacked elements, is in [FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#which-party-expands-full-variant-and-deletion-neighbourhood-expansions).

**The date kinds need a `parse_date` ahead of them.** An element declaring `adjacent_years`, `adjacent_days`, or `day_month_swaps` needs a `parse_date` transform emitting the default `YYYYMMDD` layout before it. The first row whose value is not eight digits refuses the exchange, whichever party is the receiver. An eight-digit value that is no real calendar date, such as `19990229`, emits no candidate.

**Which party expands.** `transpositions`, `adjacent_years`, `adjacent_days`, and `day_month_swaps` are generated by the receiving party alone, and the result is the same whichever party that is. `edit_distances` is generated by both parties. This follows from the method named and is not authored ([one-sided-fuzzy-expansion.md](notes/one-sided-fuzzy-expansion.md)).

#### Transform steps

Each step in a `transform` array applies one function from the cleaning and standardizing function library. Steps are applied in order.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `function` | string | yes | Name of the function to apply (see Available functions in the [Data standardization](#data-standardizing-transformations) section) |
| `params` | object | no | Function-specific parameters |

#### Swapped keys

When a `swap` array is present, both parties place the two named elements' values in sorted order before building the key: the value that sorts first takes the earlier of the two positions. Records whose two values agree and records whose two values are reversed build the same key value, so both match. For example, a key might match first name swapped with last name to catch names reversed at one agency. The values are sorted after each element's `transform` and `generate_fuzzy_comparisons`, so the order compared is the one the key holds ([FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#where-the-expansion-runs-after-the-element-transform-into-the-cross-product)).

Two records in one file that hold the same two values in opposite orders build the same key value, so neither matches on that key, whichever party is the receiver. Both parties need a build that sorts: a partner on an earlier build sends or expects the key in other orders.

A `swap` target names an element by its `name` if it declares one, otherwise by its `field`. The terms are rejected when they are decoded if:

- a target matches no element of its key;
- the two elements declare different [`generate_fuzzy_comparisons`](#element-fields) (both must declare the same value, or neither one);
- the two elements declare different [`transform`](#element-fields) pipelines. An omitted `transform` and an empty list are the same pipeline, and `params` keys are compared without regard to order. Cleaning that belongs to one column rather than to the key goes in that column's [data standardizing transformation](#data-standardizing-transformations).

A swapped key costs what the same key without `swap` costs: sorting adds no value per record toward the [`single-pass`](#linkage_termslinkage_strategy) dataset ceiling or to a count-only exchange's padding.

#### Keys that run only where a field is missing

A key with a `condition` matches only pairs where one side's record has no valid date of birth. It keeps a key without the date, such as first name, last name, and the last four SSN digits, from matching two people who share those values and have different dates:

```yaml
linkage_terms:
  linkage_keys:
    - name: "FN + LN + SSN4, one side without a date of birth"
      elements:
        - field: first_name
        - field: last_name
        - field: ssn4
      condition:
        missing_field: date_of_birth
```

- **What counts as missing.** A date your cleaning drops: an empty cell, a value that does not parse, a date before 1900, or one on the placeholder list, and a date whose month and day are both 01 ([filler dates](spec/DEFAULT_STANDARDIZATION.md#filler-dates)). A missing date is never read as a disagreement.
- **Which pairs it matches.** A pair where both records have a valid date is not matched by this key, whether the dates agree or not. Put the keys that match on the date before it.
- **How it runs.** As two rounds, in each of which one side sends only its records without a date and the other sends all of its records. It is one key in the terms, the consent display, and the review, and it costs two candidate values per record toward the [`single-pass`](#linkage_termslinkage_strategy) dataset ceiling.
- **What it tells the partner.** A party receiving the result learns, for each pair matched through the key, which record had no valid date of birth. Whatever its role, your partner also learns how many of your records not yet matched at the key have no valid date of birth. Both parties' displays state both, and where no other key matches on the date of birth they list it as `date of birth (only whether it is present)`. A count-only ([`psi-c`](#linkage_termsalgorithm)) exchange writes no result, and in each of the key's two rounds a party sends the same number of encrypted values for each of its records, a random dummy for each record the round leaves out, so the rounds do not tell your partner how many of your records have no valid date of birth. The software of the party that computes the count does learn, for each match through the key, which of the two records had none. Its displays state neither. What the receiving party's software derives from the two rounds is in [the specification](spec/PSI_C.md#what-each-party-learns-and-on-what-basis).
- **An input with no column for the field.** The key runs with every record counted as having no valid date of birth. A date-of-birth column whose name Alcove does not recognize ([the column names it infers from](spec/DEFAULT_STANDARDIZATION.md#type-inference-from-column-names)), such as `birth_datetime`, counts as no column; declare it in the [input metadata](#input-metadata) with `type: date_of_birth` and `role: linkage`. A column your `standardization` or `metadata` names that the file does not have is refused.
- **What is refused.** The terms are rejected when they are decoded if `missing_field` names a field not in `linkage_fields`, a field that is not a `date_of_birth`, or a field one of the key's own elements matches on.

The specification is in [PROTOCOL.md](spec/PROTOCOL.md#keys-with-a-missing-field-condition).

### `linkage_terms.legal_agreement`

*Type:* object  
*Required:* no  
*Consistency:* mandatory if present

Reference to the legal data sharing agreement authorizing this exchange, the purpose of the disclosure under it, and the agreement's expiration date. A single agreement can authorize several purposes; `purpose` is a brief readable statement of the one this exchange is for, recorded in cleartext into the exchange record where stated. A record whose terms state no purpose holds none ([COMPLIANCE_PRIVACY_LAWS.md](COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations) sets the record beside 45 CFR 164.528). Only `reference` is required when the block is present; `purpose` and `expiration_date` are each omitted when the agreement states none. `reference`, `purpose`, and `expiration_date` are each cross-checked against the partner's, and a field one party states and the other omits counts as a mismatch; a mismatch cancels the exchange. With no `expiration_date`, the agreement does not expire. The check is byte-exact, so both parties must configure identical text -- including the same Unicode normalization form; the same wording in a different normalization counts as a mismatch. If `expiration_date` has passed, the exchange fails before any data is transmitted.

```yaml
linkage_terms:
  legal_agreement:
    reference: "MOU-2025-0042"
    purpose: "Audit and evaluation of the State tutoring program"
    expiration_date: "2027-12-31"
```

### `linkage_terms.payload`

*Type:* object  
*Required:* no  
*Consistency:* mandatory if present

Additional data columns transmitted after the intersection is identified, over the established encrypted channel. Each party independently specifies what they will send and what they expect to receive. Column descriptions sent to the partner constitute a data dictionary.

```yaml
linkage_terms:
  payload:
    send:
      - name: "enrollment_date"
        description: "Date of program enrollment (YYYY-MM-DD)"
      - name: "benefit_amount"
        description: "Monthly benefit amount in USD"
    receive:
      - name: "case_id"
        description: "Partner agency case identifier"
```

A party that declares it receives no output (`output.expects_output: false`) may not list `payload.receive` columns: it cannot receive payload for matched records it never gets, so the combination is refused. A non-receiving party is sent no payload and refuses any it is sent regardless, so a non-receiving helper never receives the partner's disclosed columns. It may still `send` payload (to a partner that does receive output).

`payload.send` and `payload.receive` are the exchanged data dictionary, cross-checked as a mirror (one party's `send` against the other's `receive`) at every run's terms exchange, before any key or payload moves. In practice you rarely author either: accepting an invitation sets `payload.receive` from the invitation's `send`, a recurring exchange fills an unset one on its first run, and inviting or [`alcove terms update`](CLI.md#changing-the-terms-of-an-established-partnership) writes `payload.send` from your metadata.

- **`payload.send`** -- the columns this party discloses. At the terms exchange a run states the columns its [input metadata](#input-metadata) actually transmits (`is_payload: true` and `role` not `ignored`), so the dictionary shown for consent and written into the [exchange record](spec/EXCHANGE_RECORD.md) matches what flows. A `send` naming exactly that set is stated as written, descriptions included; one that differs is replaced by the transmitted set, and your partner meets the difference as a [change to your terms](#when-your-partners-terms-change). Where the configuration lists a `payload.send` and the metadata sends a column it does not list, the run warns before it connects, naming the column. An `alcove invite`, an `alcove terms update`, and every web app invitation state the transmitted set wherever the metadata is known, and one made from the configuration rewrites `payload.send` to it and warns. A web re-invitation from a saved exchange states it from the saved metadata, or repeats the saved `send` where no metadata was saved.
  - Accepting an invitation that declares `receive: []` gives you `send: []`. If your metadata then transmits a column (one declared `is_payload: true`; inference sends none), your partner meets it as a terms change and refuses it unless it takes it on. Mark such columns `is_payload: false` (or `role: ignored`) to send none.
  - A partner entitled to no result is sent no payload, so there `send` is stated as written.
- **`payload.receive`** -- what this party expects to be disclosed. Declaring it, including an explicit `receive: []`, is strict: a partner whose stated `send` differs is a [terms change](#when-your-partners-terms-change) this party takes on or refuses before any linkage round, association table, or payload moves, under either [linkage strategy](#linkage_termslinkage_strategy). Omitting it lets an invitation be made without knowing the partner's columns: a recurring exchange fills it on its first run ([Leaving `payload.receive` unset](#leaving-payloadreceive-unset)), and a one-off run takes whatever the partner sends. Omitting it never changes what is disclosed: each sender's own metadata governs what it sends. The columns that arrive are checked against the partner's stated `payload.send`, and a difference ends the run with no result.
  - Where you declared `expects_output: false`, your partner sends no payload, so the empty `receive` required of you there contradicts nothing.
  - To go ahead with columns a strict `receive` refuses, list them in your `receive`, or remove `receive` so a recurring exchange sets it on its next run; to go ahead with none, have your partner mark them `is_payload: false` (or `role: ignored`).

Each list names a column once. A column named twice is handled by where it is written:

- **In your own file**, a later entry that states nothing the first does not is read once with it, [with a warning](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use). A later entry that states more, such as a description the first entry lacks or a different value for a key the first states, is refused, and the message names both entries.
- **In a partner's invitation**, the first entry stands, with its description, and the exchange does not fail.

How the terms exchange holds both lists, and how an unset `payload.receive` is filled on the first run, are specified in [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md#payload-disclosure-consent).

#### Leaving `payload.receive` unset

Leave `payload.receive` out, and the first run of a recurring exchange fills it in:

- Once the terms exchange has passed its checks, before any key or payload moves, the run records the columns your partner's terms declare it sends as your `payload.receive`. `alcove exchange`, the online `alcove invite` and `alcove accept`, and a quick exchange run with `--save` write them into the `alcove.yaml` they run from; the web app writes them into the saved recurring exchange on its first run from Recurring exchanges. On the [console](CONSOLE.md), an exchange records them in your working folder's `alcove.yaml`. A console quick exchange records them nowhere.
- A command-line run at a terminal first shows the columns your partner declares and asks whether to take them. Yes records them and the run continues; no ends the run (exit 64) before any of your linkage keys or payload are sent. A partner declaring no column is not asked about. See [CLI.md](CLI.md#your-partners-first-payload-columns).
- A run with no terminal on stdin, an `INPUT_FILE` of `-`, a quick exchange given `--consent-to-terms`, an `alcove accept --consent-to-terms`, or a run the console drives takes the columns without asking. A command-line run writes one line naming the columns and the configuration it wrote them to, at every log level, and on its event stream; the web app and the console's run view show them, as information, when the run ends, and a scheduled web run puts them in the diagnostic log.
- Every later run holds your partner to that list.
- If the list cannot be written, for example because the file is read-only, the run stops before any linkage key or payload moves, naming the file.

`alcove init` and the configuration `alcove invite` writes leave the key out, with a comment where it would go. Nothing is filled for an explicit `receive: []`, a count-only (`psi-c`) configuration, one with `expects_output: false`, or a run refused at the terms exchange. A one-off exchange - a quick exchange without `--save`, or a web exchange run from the invitation - records nothing and takes whatever the partner sends. Filling the list is not a terms change; a later difference from it is.

#### When your partner's terms change

Your terms state the columns your input metadata sends, whatever `payload.send` lists. When you add or drop a payload column in your input, just run: your partner meets the new set as a change to its terms at the terms exchange, before any key or payload moves.

The party whose terms differ from its partner's decides on what it receives: the columns its partner now sends or no longer sends, compared against its `payload.receive`, a narrowing decided as an addition is. Columns it sends that its partner's terms do not receive are shown too, but are the partner's to decide. Any other agreed term that differs - a legal agreement, the linkage keys - is part of the same change, and the party that receives the first terms message (the responder) is the one asked about it. To have your partner take on a change you made by hand, send it with [`alcove terms update`](CLI.md#changing-the-terms-of-an-established-partnership).

What a run shows and does when it meets a change - the prompt at a terminal, the refusal (exit 64) and `alcove.proposed-terms` file when unattended, and the changes no run can continue under, including a partner `deduplicate` other than the one [`expected_partner_deduplicate`](#expected_partner_deduplicate) holds - is in [CLI.md](CLI.md#when-your-partners-terms-change). The web app's handling is in [MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#when-your-partners-terms-change) and the console's in [CONSOLE.md](CONSOLE.md#when-your-partners-terms-change).

---

## Connection

Specifies the communication channel and server addresses. The partner shared secret is configured separately, in the top-level [`authentication`](#authentication) block; for WebRTC, the inviter/acceptor peer-addressing role is [`connection.role`](#connectionrole).

### Connection blocks by channel

The smallest block each channel takes, to paste into `alcove.yaml` in place of the placeholder `alcove init`, `alcove invite`, and `alcove accept` write. Every field is described in the sections below; the tuning under [`connection.options`](#connectionoptions) is optional everywhere.

**SFTP** -- both parties connect to one SFTP server and exchange files in a directory there:

```yaml
connection:
  channel: sftp
  server:
    host: sftp.example.org
    port: 22
    path: /exchanges/agency-a-agency-b/
    username: alcove
    private_key: "@/run/secrets/id_ed25519"
```

Supply exactly one credential beside `username`, `password` or `private_key`, best written as an [`@`-file reference](#file-references). The server's host key is pinned in [`host_key_fingerprint`](#sftp-server-authentication), which an interactive first run records for you.

**Shared-folder** -- both parties read and write one directory each has mounted (a network share, or a folder a sync tool keeps in step with the partner's):

```yaml
connection:
  channel: filedrop
  path: /mnt/sftp-share/exchanges/agency-a-agency-b
```

In the container, mount the directory at `/rendezvous` and write `path: /rendezvous`. There is no server and no credential: access to the directory is the access control. For separate drop and pickup folders, use the [`inbound_path`/`outbound_path`](#connectioninbound_path--connectionoutbound_path) pair.

**WebRTC** -- both parties connect through a coordination server and exchange data over a direct peer-to-peer channel:

```yaml
connection:
  channel: webrtc
  server:
    host: api.peerjs.com
    port: 443
  role: inviter
```

The peer addresses are derived from the shared secret; [`connection.role`](#connectionrole) is `inviter` on the party that issued the invitation and `acceptor` on the party that accepted it. `alcove accept` writes this block whole from the invitation, including the invitation's relay as [`invitation_relay`](#connectioninvitation_relay).

A webrtc connection takes only the keys listed below; any other, such as `allowed_relay` for [`allowed_relays`](#connectionallowed_relays) or a `server` key written beside `server`, is a usage error (exit 64) naming the key.

**Which to pick.** [Three ways to connect](../site/guides/index.md#three-ways-to-connect) says when to pick each, [DESIGN.md](DESIGN.md#channels) describes each channel, and [DEPLOYMENT.md](DEPLOYMENT.md) how to operate it. The two parties need not name the same file-based channel: one party's `filedrop` mount can be a directory the other reaches over `sftp`. Both parties must be on WebRTC to use it.

### `connection.channel`

*Type:* enum: `webrtc` | `sftp` | `filedrop`  
*Required:* yes

The communication channel for the exchange. See [DESIGN.md](DESIGN.md#channels) and [DEPLOYMENT.md](DEPLOYMENT.md) for infrastructure requirements for each channel.

| Value | Description |
|-------|-------------|
| `sftp` | Parties connect to a shared SFTP server and exchange files there |
| `webrtc` | Both parties connect via a PeerJS coordination server and exchange data over a WebRTC data channel |
| `filedrop` | Parties exchange files through a locally-mounted directory (e.g. a network folder backed by an SFTP server, to which their partner connects directly) |

### `connection.path`

*Type:* string  
*Required:* filedrop only, unless the split [`inbound_path`/`outbound_path`](#connectioninbound_path--connectionoutbound_path) pair is used instead  
*Applies to:* `filedrop`

Absolute path to the shared folder on the local filesystem, used in shared mode (one directory both parties read and write). Both parties must be able to read and write files in this directory. Use `file://` URLs with the CLI for quick exchanges. Mutually exclusive with the `inbound_path`/`outbound_path` pair; supply exactly one of the two forms.

```yaml
connection:
  channel: filedrop
  path: /mnt/sftp-share/exchanges/agency-a-agency-b
```

### `connection.inbound_path` / `connection.outbound_path`

*Type:* string  
*Required:* no (the split alternative to a single shared folder)  
*Applies to:* `filedrop` (top-level) and `sftp` (under `server`, see below)

A *split* configuration for deployments where the inbound and outbound folders are separate - a managed share, or an SFTP server with distinct drop and pickup directories. This party reads the peer's files from `inbound_path` and writes its own to `outbound_path`; the deployment bridges the two parties' folders (one party's outbound is the other's inbound). Each party chooses its own directories.

Rules:

- Set both halves together, or neither; the pair is mutually exclusive with the single `path` (filedrop) / `server.path` (sftp).
- The two directories must differ. This is checked at config validation and again when the connection opens, after normalizing redundant separators, `.` segments, a trailing slash, and, for filedrop, backslashes. Not caught, and the operator's to keep distinct: `..` segments (which may cross a symlink), case (Windows filesystems are case-insensitive), and, for SFTP, a relative path versus the absolute path it expands to under the login home.
- A split configuration requires retain mode (`options.retain_files: true`), which in turn requires `lockless_rendezvous: true` and `timestamp_in_filename: true`; see [docs/spec/FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#split-inboundoutbound-directories).
- filedrop paths must be absolute. SFTP paths may be absolute or relative. The start-up check covers *both* directories: an earlier exchange's files are ignored, and any other protocol file is refused, so an SFTP login home holding such files will be rejected ([Directory exclusivity](#directory-exclusivity)).

```yaml
# Shared-folder with separate inbound and outbound folders
connection:
  channel: filedrop
  inbound_path: /mnt/share/from-partner
  outbound_path: /mnt/share/to-partner
  options:
    retain_files: true
    lockless_rendezvous: true
    timestamp_in_filename: true
```

**From the CLI.** Pass `--outbound-path DIR` on the quick exchange, `alcove invite`, `alcove accept`, or `alcove exchange`. The directory the command already names becomes the inbound directory - the server URL or positional path for the quick exchange, invite, and accept, or the loaded config's directory for `alcove exchange` - and `--outbound-path` becomes the outbound. It applies to `sftp` and `filedrop`, is validated under the same rules, and requires retain mode: pass `--retain-files` (which implies `--lockless-rendezvous` and `--timestamp-in-filename`), or, for `alcove exchange`, have `retain_files: true` in the config. Each party sets its own.

```sh
# Quick exchange over split shared folders: read your partner's files from
# from-partner, write your own to to-partner, retaining a transcript of both.
alcove --retain-files --outbound-path /mnt/share/to-partner \
  file:///mnt/share/from-partner records.csv ./results/
```

**Mirror relationship across an invitation.** When an invitation holds a split-directory endpoint, the acceptor's seeded connection block is the inviter's mirror image: the acceptor's `inbound_path` is the inviter's `outbound_path`, and its `outbound_path` the inviter's `inbound_path`. `alcove invite` writes the inviter's own pair onto the endpoint and the swap is applied only on the accepting side. The seeded block also holds the retain-mode options, so it is runnable once the credential placeholders are filled in. Two fixed container mounts, such as `/data/in` and `/data/out`, can therefore stay the same on both sides. Where the two parties' paths or channels differ (one party syncing a local `file:///` directory to a server the other reaches over `sftp://`), the operator edits the paths, host, and channel in the normal accept flow. An SFTP login-home (unset) path conveys the roles with no suggested path. An online acceptance takes the pair only where its URL names the same place, and otherwise uses the URL's directory for both ([CLI.md](CLI.md#online-acceptance)).

### `connection.server`

*Type:* object  
*Required:* yes (webrtc and sftp only)  
*Applies to:* `webrtc`, `sftp`

The primary server for the exchange. For WebRTC this is the PeerJS coordination server; for SFTP this is the SFTP host. A URL may be supplied as a convenience and will be decomposed into its component fields; the component fields are the authoritative form. The component fields are percent-decoded from the URL form, so author a reserved or non-ASCII character percent-encoded in the URL (for example a space as `%20`); it is stored decoded.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `host` | string | yes | Hostname or IP address alone, with no scheme, user, port, path or space: on SFTP a url or `host:2222` is refused, and on WebRTC an IPv6 address goes in square brackets. |
| `port` | integer | no | Port number, not 0 on WebRTC. Unset, it is 22 for SFTP, the SSH library's default, to which Alcove passes no port; and 443 for WebRTC signaling, or 80 when `secure` is `false` |
| `path` | string | no | URL path for WebRTC signaling, starting with `/` and holding no `?`, `#`, `@`, `\` or space; remote working directory (shared mode) for SFTP |
| `inbound_path` | string | SFTP only | Inbound (peer-written) remote directory for a split-directory exchange; see [`connection.inbound_path` / `connection.outbound_path`](#connectioninbound_path--connectionoutbound_path). Set with `outbound_path`; mutually exclusive with `path`; requires retain mode |
| `outbound_path` | string | SFTP only | Outbound (self-written) remote directory for a split-directory exchange; the companion to `inbound_path` |
| `username` | string | SFTP-consumed; on webrtc [not used](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use) | Username for server authentication. An empty one is refused, and so is a run with none here and no `--server-username` |
| `key` | string | WebRTC only | PeerJS API key for private PeerJS servers; omit when using a public server. Defaults to `peerjs`, the key a PeerJS deployment serves under unless it is configured otherwise |
| `secure` | boolean | WebRTC only | Whether the signaling socket is opened over TLS (`wss:`) rather than plain `ws:`. Defaults to `true`. Set `false` only for a server reached with no network in between, such as a loopback or test server: signaling carries the derived rendezvous ids and both parties' candidate addresses. A browser peer has no equivalent field: it takes the scheme from the page it was served over. The `port` default follows it - 443 when secure, 80 otherwise - and `path` defaults to `/` |

#### SFTP server authentication

SFTP requires at most one primary authentication method alongside `username`. `private_key_passphrase` is a companion to `private_key` and is invalid without it.

| Field | Type | Description |
|-------|------|-------------|
| `password` | string | Password authentication; `@`-file recommended |
| `private_key` | string | The SSH private key: `@` followed by the path of its file (`@~/.ssh/id_ed25519`), recommended, or the key's own text. A path without the `@` is refused |
| `private_key_passphrase` | string | Passphrase for an encrypted private key; only valid with `private_key`; `@`-file recommended |
| `keyboard_interactive` | boolean | Answer the server's `keyboard-interactive` authentication prompts with `password`, in addition to offering the direct `password` method; only valid with `password`. Enable this for a server that disables the SSH `password` method but accepts the same password over `keyboard-interactive`. Every prompt is answered with the same configured password, so it cannot satisfy a multi-prompt or one-time-code challenge. Default `false`. Applies to the CLI `sftp` channel only. |
| `host_key_fingerprint` | string or list | OpenSSH SHA256 host-key fingerprint (`SHA256:<43 standard base64 chars>`, the `+`/`/` alphabet OpenSSH emits, not base64url), or a non-empty list of them. When set, the server's host key is verified before authentication and the connection is rejected unless it matches one listed fingerprint. A list allows host-key rotation with no failed exchange: pin the incoming key beside the current one for the rekey window, then drop the old entry. When absent, a non-interactive run is refused and an interactive run prompts with the presented fingerprint and records it on confirmation; see [CLI.md](CLI.md#sftp-host-key-trust). `@`-file supported (per entry). Applies to the CLI `sftp` channel only. |

A `--server-password`, `--server-private-key`, or `--server-private-key-passphrase` flag replaces that field for one run, and the file's `@`-file for that field is then not read, so a run can name another file where the configuration's own cannot be read. A passphrase field the flags leave in place is still read.

A whole `sftp` block with a credential in it, and the block each other channel takes, is under [Connection blocks by channel](#connection-blocks-by-channel).

```yaml
# SFTP host-key rotation: pin the incoming key alongside the current one for the
# rekey window so either is accepted, then drop the old entry after the cutover.
connection:
  channel: sftp
  server:
    host: sftp.example.org
    host_key_fingerprint:
      - "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s" # current
      - "SHA256:0PNQ1x9Pe3aaFqkPq0n8Uihhi8nN2nx2nKQ0gWqXm8s" # incoming
```

#### On-demand server provisioning

When the primary server is started on demand rather than always running, so that it uses no resources between exchanges, a `provision` sub-object can be added to `server`. It names an HTTPS endpoint that Alcove calls to start the server. The server has a fixed, known address: the static `host` and other `server` fields are in both parties' configs beside `provision`, and `alcove exchange` calls the endpoint before every run. An online `alcove invite` or `alcove accept` and a quick exchange call it too, taking the block from `--server-provision`, or, for an `accept`, from a [kept configuration](CLI.md#online-acceptance) for the same server. Both parties may call it independently.

**Alcove waits up to 11 minutes for the server to be up**, and says so when it starts to wait. While the server may still be starting, it calls the endpoint again after a short pause. On `sftp`, once the endpoint answers `2xx`, it keeps trying the server's port until the server answers, within the same 11 minutes. Where the server is not up in that time, the run stops with exit 69: check the server and the service that starts it, then run the command again.

**What your service must do:**

- **For an SFTP server, answer `2xx` once the start is under way.** A function that only makes your cloud provider's start call and passes on its `2xx` answer is enough: Alcove waits for the server itself.
- **For a WebRTC coordination server, answer `2xx` only once the server accepts connections.** Alcove connects to it at once after any `2xx` answer, `202` included, and tries once.
- **Until you can answer `2xx`, answer `503`, or hold the request open.** Alcove calls again after a `503`, after a `429`, after a gateway in front of your service gives up (`408`, `502`, `504`, or `524`), and after a call it has waited on too long itself. Holding a request past your gateway's limit, or past [how long Alcove waits on one call](spec/SFTP_CONNECTION.md#server-provisioning-endpoint-call), gains nothing.
- **Accept repeated calls.** A call that arrives while the server is starting, from this run or your partner's, must not start a second server or restart the first. A call that arrives once the server is up is answered `2xx`.
- **Answer another error, such as `500`, when the server cannot be started.** The run then stops at once.

Alcove never stops the server: stopping an idle one is the endpoint's or its operator's job.

Alcove does not make servers. To use a new server for an exchange, make it with your own script, write its address into the configuration with `alcove config set connection.server.host=ADDRESS`, and then run `alcove invite`, which names that address in the invitation. Where the file pins the earlier server's host key, set `connection.server.host_key_fingerprint` to the new server's in the same way.

The fields, a misspelled one refused:

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `mode` | string (`start`) | no | `start` when unset; see [Configurations with `mode: create`](#configurations-with-mode-create) for an older file |
| `host` | string | yes | Hostname of the provisioning API |
| `port` | integer | no | Port, 1-65535; defaults to 443 |
| `path` | string | no | API path; defaults to `/` |
| `auth` | object | no | Authentication credentials (see [HTTP service authentication](#http-service-authentication-auth)) |

```yaml
# Wake a serverless PeerJS instance before connecting
connection:
  channel: webrtc
  server:
    host: peerjs.example.org
    port: 443
    provision:
      host: api.example.org
      path: /peerjs/start
      auth:
        bearer: "@provision.key"
```

##### How `alcove exchange` calls the endpoint

The call comes before the run's first connection to the server, [SFTP host-key trust](CLI.md#sftp-host-key-trust) included. Every check the run can make without contacting anything comes first, so a run refused by one of them sends nothing: the configuration and key file, the input file and linkage terms, the signing key, the shared secret's format and expiry, and, on an SFTP server with no pinned host key, whether the run is interactive. Host-key confirmation and verification, the key exchange, and terms agreement come after it. After a `2xx` answer the run connects to the static `server` fields, on `sftp` once the server's port answers. A refused sign-in or a wrong host key then stops the run, as in any other run. Each party calls independently, in either order or at once. The request, which answers are asked again, and the exit code of each other answer are in [SFTP_CONNECTION.md](spec/SFTP_CONNECTION.md#server-provisioning-endpoint-call).

An online `alcove invite` or `alcove accept`, and a quick exchange, take the block from `--server-provision` and its credential flags instead ([Starting the server on demand](CLI.md#starting-the-server-on-demand)), and send the call at the same point with the same exit codes: after the checks they can make from their own inputs and before the host-key probe and the first connection. An online invite gives you the invitation after it, once the server is up. The configuration an online invite or accept, or a quick exchange with `--save`, writes keeps the block with its `@path` references, so every later `alcove exchange` sends the same call. An online `alcove accept` given no `--server-provision` over a kept configuration that names the same SFTP host and port takes that file's block. An invitation never carries the block: each party states its own endpoint and credential.

##### Configurations with `mode: create`

Version 0.9.0-beta.2 and earlier read a second mode, `create`, in which `alcove invite` had the endpoint make a new server and wrote its address into `server`. A configuration with `mode: create` loads, and nothing calls the endpoint it names: `alcove exchange` and `alcove invite` use the address in `connection.server`. `alcove check` and a run warn that the block does nothing, and `alcove invite` prints a warning with the command that takes the block out:

```sh
alcove config set --unset connection.server.provision
```

`alcove config set` refuses to write `mode: create`, and still edits the other settings of a file that holds it. Take out the whole block, as that command does. Until you do, a missing file that its `auth` names stops nothing. A block with only its `mode` removed is a `start` block, so every run would call its endpoint.

Where such a configuration has no `connection.server.host`, a command that validates it, such as `alcove exchange` or `alcove invite`, exits 64. Put the server's address there, in the file.

### `connection.sftp_relay`

*Type:* string  
*Required:* no  
*Applies to:* `sftp`

The `wss://` address of the [SFTP relay](DEPLOYMENT.md#websocket-to-tcp-proxy) in front of `connection.server`, for a partner who accepts in the web app: a browser cannot open a connection to an SFTP server itself, so it reaches the server through that relay.

- **Form.** The rule [`--sftp-relay`](CLI.md#offline-invitation) applies: a `wss://` url naming a host, an optional port, and a path, with no user name, query, fragment, or port 0. Capital letters in the host, and `:443`, are taken: `wss://Relay.Example.org:443/sftp` is read as `wss://relay.example.org/sftp`, and the file is left as you wrote it. Any other url is a usage error (exit 64) naming `sftp_relay`, which says what is wrong with it, with an example ([INVITATION_TOKEN.md](spec/INVITATION_TOKEN.md#the-sftp-relay-url)).
- **In an invitation.** `alcove invite` names it in the invitation it makes from this configuration; `--sftp-relay` replaces it for that invitation and does not change it in the file. An online invite over an `sftp://` or `ssh://` URL writes its `--sftp-relay` here in the configuration it saves. `alcove accept` writes the relay an SFTP invitation names here in the configuration it writes: offline, and online where your URL names the invitation's server and port. It does not write one into a configuration it keeps.
- **In a run.** A command-line run connects to the server over SSH and does not read it.
- **In a browser party's run.** The browser dials this relay unless its user enters another for the exchange, and SSH runs through the relay, end to end between the browser and the server. The server sees the relay host's address, not the party's. What the relay's operator must deploy and allow: [DEPLOYMENT.md](DEPLOYMENT.md#websocket-to-tcp-proxy). `max_reconnect_attempts` bounds only what a browser party does after its first connection ([limits of the browser path](DEPLOYMENT.md#limits-of-the-browser-path)).
- **On another channel.** A `filedrop` or `webrtc` connection that holds it is refused (exit 64), by `alcove invite` and `alcove exchange` alike.
- **In the web app.** Importing this file with its `.alcove.key` asks for the SFTP relay the browser runs the exchange through, filled in from this value, and the web app's export to the command line writes the relay back here ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#an-exchange-run-over-sftp)).

```yaml
connection:
  channel: sftp
  sftp_relay: "wss://relay.example.org/sftp"
  server:
    host: sftp.example.org
    path: /exchanges/agency-a-agency-b/
    username: alcove
    private_key: "@/run/secrets/id_ed25519"
```

### `connection.role`

*Type:* string (`inviter` | `acceptor`)  
*Required:* no  
*Applies to:* `webrtc`

Records this party as the inviter or acceptor for WebRTC peer addressing. It is independent of the PSI protocol roles, which [`linkage_terms.output`](#linkage_termsoutput) determines. For `sftp` and `filedrop` the field is not part of the schema and is refused as an unrecognized key.

**Required on a `webrtc` connection the CLI runs, and the two parties must differ.** Each party's PeerJS peer ID is derived from the shared secret and its own label, and it dials the ID the other's label derives. A CLI configuration missing it is a usage error before anything is dialed, and two parties with the same value fail at the coordination server with an ID collision. It also fixes the key-exchange role (`acceptor` -> initiator, `inviter` -> responder), so do not edit it to fix a connection.

`alcove invite` and `alcove accept` set it on every WebRTC connection block they write. A web app's `http://`/`https://` address or a `ws://`/`wss://` URL given to `alcove invite` builds the webrtc connection block and an invitation naming the same host, port, and path; `alcove accept` seeds its block from that endpoint. See [Inviting over WebRTC](CLI.md#inviting-over-webrtc). The web application supplies the label from its own flow.

```yaml
connection:
  channel: webrtc
  server:
    host: api.peerjs.com
  role: inviter
```

### `connection.stun`

*Type:* array  
*Required:* no  
*Applies to:* `webrtc`

STUN servers for ICE candidate gathering. Each entry is a `stun:` or `stuns:` URI that names a host, or several separated by commas: `stun:a.example.org:3478,b.example.org` is read as `stun:a.example.org:3478` and `stun:b.example.org`, a url naming no scheme taking the first url's. An entry holding a url that is not valid, an empty one after a trailing comma included, is refused ([A relay entry listing several urls](spec/EXCHANGE_FILE.md#a-relay-entry-listing-several-urls)). Not valid, with an error naming the entry and the url's position but never the url: a scheme with no host (`stun:`), a user before the host (`stun:user@host`), a query string (`stun:host:3478?x=1`), a path (`stun:host:3478/x`), or a fragment (`stun:host:3478#x`). A url names at most one port, from 1 to 65535, and an IPv6 address goes in brackets (`stun:[2001:db8::7]:3478`); the CLI refuses any other port, and any more colons after the host ([Settings no run can use](spec/EXCHANGE_FILE.md#settings-no-run-can-use)).

> **Honored by the CLI only.** A `stun` list replaces the CLI's built-in default; a run that lists no STUN url asks its first TURN url's host where that url runs over UDP, and uses the default otherwise. The CLI queries only the first STUN url it lists ([the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). The browser takes its servers from the exchange's own Connection settings ([WEB_APP.md](WEB_APP.md#connection-settings)), so these fields change nothing a browser gathers. The default, what it discloses, and the idiom for gathering host candidates only are in [CLI.md](CLI.md#stun-and-what-it-discloses).

```yaml
connection:
  stun:
    - "stun:stun.example.org:3478"
    - "stuns:stun2.example.org:5349"
```

### `connection.turn`

*Type:* array  
*Required:* no  
*Applies to:* `webrtc`

TURN servers for the case where a direct peer-to-peer connection cannot be established.

The CLI passes these entries to its peer connection; the browser uses the exchange's own Connection settings instead ([WEB_APP.md](WEB_APP.md#connection-settings)). Which of the relays it lists, these and the [invitation's](#connectioninvitation_relay), a CLI run allocates on is [the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator); [`allowed_relays`](#connectionallowed_relays) narrows them. What a relayed run has been verified to do and the certificate the CLI requires of a relay are in [CLI.md](CLI.md#turn), with the exit code (64) of a refusal before anything is dialed and the refusals of an unknown key and of a `server` key in the wrong place; the refused `url` and `transport` values are in this table's `url` row.

A `url` may set no query parameter other than `transport`, and no path or fragment (`turns:host:443/x`, `turn:host#x`); a `url` holding an `@` is refused as naming a user before its host. A refusal names the entry and the refused part and never repeats the url or a value, so a credential pasted into the url is not echoed. A `url` may list several urls separated by commas, read as [`stun`](#connectionstun) reads them, and each keeps the entry's `username`, `credential` and `credential_type`. Credential type `hmac-sha1` describes how a deployment issues a time-limited credential; the issued value is still sent as the password, so both types take the same shape here.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | string | yes | TURN server URI: `turn:` or `turns:` followed by a host, with `transport` unset or lowercase `tcp` (`udp` too on a `turn:` url). A host-less `turn:`, a user before the host (`turn:user@host` -- the credential goes in `username` and `credential`), a path, a fragment, or any other `transport` value, which the ICE layer would otherwise drop silently, is refused, and the CLI refuses a port that is not from 1 to 65535, and a url with any more than a host and one port (`turn:alice:password:3478`). An IPv6 address goes in brackets: `turn:[2001:db8::7]:3478` |
| `username` | string | with `credential` | TURN username |
| `credential` | string | with `username` | TURN credential; `@`-file recommended |
| `credential_type` | enum | no | `password` (default) \| `hmac-sha1`; only with `credential` |

```yaml
connection:
  turn:
    - url: "turns:turn.example.org:443"
      username: alice
      credential: "@/run/secrets/turn.key"
```

**An entry with no `username` or `credential`.** Set both or neither. An entry with neither is for a relay that accepts credentials derived from the exchange's shared secret: each run derives one from the secret it currently holds, valid for one hour, and presents it to the first TURN url it lists ([the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator)). The run's output states when the credential expires. The run waits for its partner in connection attempts of ten minutes, each after the first with a freshly derived credential, so a long [`peer_timeout_ms`](#shared-options) does not outlast the credential. Once the partner connects it is not renewed. Its expiry stops a new relay allocation and does not end one already open, so a relayed exchange is not cut when the credential expires while the relay keeps the allocation. The derived credential and its signing key are never written to the configuration or the key file. A run with no shared secret refuses such an entry, naming its url. The derivation: [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#relay-credential-derivation).

```yaml
connection:
  turn:
    - url: "turns:relay.example.org:443?transport=tcp"
```

**An entry naming a provider.** An entry may name Cloudflare's TURN service in place of a server. Each run then mints a credential from your own Cloudflare account and uses Cloudflare's relay in that entry's place, so you need not mint one by hand before each exchange. Honored by the CLI only.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `provider` | enum | yes | `cloudflare` |
| `key_id` | string | yes | The TURN key's id, from your Cloudflare dashboard: 1 to 128 letters, digits, hyphens or underscores |
| `api_token` | string | yes | The TURN key's API token, as an `@`-file: `@` followed by the path of a file holding the token, readable only by you. A token written in the configuration itself is used, with a warning to move it into a file. A token holding a space, a line break or a non-ASCII character is refused before Cloudflare is asked: copy it from the Cloudflare dashboard again |

```yaml
connection:
  turn:
    - provider: cloudflare
      key_id: "0123456789abcdef0123456789abcdef"
      api_token: "@/run/secrets/cloudflare-turn-token"
```

- **Which entry is minted.** Only the TURN entry the run uses: the first one [`allowed_relays`](#connectionallowed_relays) keeps, where an entry naming Cloudflare counts as `turn.cloudflare.com`. An entry naming Cloudflare after another kept entry is not minted, and Cloudflare is not asked.
- **What the run uses.** Each run asks Cloudflare for a credential valid for one hour and uses only the `turns:` urls on `turn.cloudflare.com` from the answer, port 443 first, so the relay's certificate is checked against Cloudflare's name. The run states when the credential expires. Cloudflare learns this machine's network address from the request, and each party's network address from the relay.
- **Waiting for the partner.** A connection attempt that would outlast the credential starts with a newly minted one. Once the partner connects the credential is not renewed.
- **What is never written.** The token and the minted credential are never written to the configuration, the key file, the event stream, the log, or an error message.
- **Refused.** An entry naming a provider sets no `url`, `username`, `credential` or `credential_type`; each is refused beside it. A `provider` other than `cloudflare` is refused too.
- **When Cloudflare refuses.** The run stops before anything is dialed, naming Cloudflare and the HTTP status it answered: 401 or 403 means Cloudflare refused the token or the key id, and 404 means the key id names no key on the account, as after the key is deleted.
- **Not in your invitation.** Your partner cannot mint under your account, so an invitation you create leaves this entry out.
- **Limits.** A run against Cloudflare's live API is not yet recorded for this form. The web app takes a Cloudflare TURN key under an exchange's Connection settings ([WEB_APP.md](WEB_APP.md#connection-settings)), not from this entry in an invitation. The request, the credential's lifetime and the urls kept: [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#provider-minted-credentials).

### `connection.invitation_relay`

*Type:* object  
*Required:* no  
*Applies to:* `webrtc`

The relay the invitation you accepted named, written here by `alcove accept` and kept by the web app with a saved exchange. An acceptance that keeps an existing configuration refreshes this block from the invitation - set to the relay it names, removed when it names none - and leaves the rest of the connection block as it is. Its keys, any other refused (a `username` or `credential` included):

| Key | Value |
| --- | --- |
| `turn` | List of urls in the grammar of [`connection.turn`](#connectionturn)'s `url` |
| `stun` | List of urls in the grammar of [`connection.stun`](#connectionstun) |
| `websocket` | One `wss://` url in the grammar of [`websocket_relay`](#connectionwebsocket_relay) |
| `websocket_exchange_id` | The id that WebSocket relay holds the exchange's key under, in the grammar of [`relay_registrar`](#connectionrelay_registrar)'s `exchange_id`; only beside `websocket` |
| `registrar` | One `https://` address, a host and an optional port, in the grammar of [`relay_registrar`](#connectionrelay_registrar)'s `url`; only beside `turn` or `websocket` |

A run lists these after your own settings: `turn` urls after your [`turn`](#connectionturn) entries, `stun` urls after your [`stun`](#connectionstun) list, and the `websocket` url after your [`websocket_relay`](#connectionwebsocket_relay). A url both name is listed once, as yours, and only when written identically in both places. A run's proof to that WebSocket relay names `websocket_exchange_id`, or the id derived from the shared secret where it names none. The invitation's TURN urls take the derived one-hour credential described under [`connection.turn`](#connectionturn); nothing is stored. Which of these relays a CLI run allocates on, and when it contacts the `registrar`: [the stated limit](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator).

**`registrar`** is named by an invitation from a web app built with a [default relay](DEPLOYMENT.md#the-default-relay), beside that relay's TURN url, its WebSocket relay url, or both. A CLI run enrolls the exchange's relay key there, with no token, before it connects, only when it allocates on this relay's TURN url with the derived credential, or dials its `websocket` url where `websocket_exchange_id` is unset ([which run enrolls](spec/RELAY_CREDENTIALS.md#enrolling-at-a-default-relay)); it says on its log when it does not. A refusal, an unreachable registrar, or no answer in time is stated on the terminal and on the [event stream](CLI.md#machine-readable-event-stream), and the run goes on with its other relays. The registrar caps the enrollments it holds for each network address, so a host running many exchanges at once can be refused.

What the relay's and the registrar's operators learn, including on an [`alcove relay check`](CLI.md#checking-the-relay-of-a-webrtc-exchange) of a configuration whose run would enroll there, is in [PRIVACY.md](../PRIVACY.md#what-supporting-services-can-observe). A run may connect through the invitation's relay where your own would have served. To stop using it, delete the block, or leave it out with [`allowed_relays`](#connectionallowed_relays), which a later acceptance does not rewrite. The format and the credential derivation: [RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#the-invitations-relay-locator).

An inviter names its relay from its own settings: the `url` of each `turn` entry that sets no `username` or `credential`, its `stun` list, and its `websocket_relay`. The invitation never holds a username, a credential, or anything derived from the shared secret.

- **A `turn` entry with a static `username` and `credential` is left out**, since your partner cannot authenticate to it. Your own runs still use it.
- **A `turn` entry naming a provider is left out** for the same reason: your partner cannot mint under your account. Your own runs still use it.
- **`alcove invite` over a `ws://` or `wss://` URL** takes the relay from `--turn` and `--stun` ([CLI.md](CLI.md#inviting-over-webrtc)), and the configuration it writes holds them as url-only `turn` entries and a `stun` list.
- **An offline `alcove invite` from a configuration whose connection is `webrtc`** names that connection's coordination server and its relay, from `turn` and `stun` as above. A configuration with neither names no relay.

The web app takes the relay from the exchange's own Connection settings instead and lists it and the invitation's the same way; the STUN urls it lists, its own and the invitation's, replace its default STUN server, as a `stun` list does on the CLI. It also adds a build's default relay where the run uses it: see [WEB_APP.md](WEB_APP.md#connection-settings) and [DEPLOYMENT.md](DEPLOYMENT.md#the-default-relay).

```yaml
connection:
  channel: webrtc
  server:
    host: peers.example.org
  role: acceptor
  invitation_relay:
    turn:
      - "turns:relay.example.org:443?transport=tcp"
    stun:
      - "stun:relay.example.org:3478"
```

### `connection.allowed_relays`

*Type:* array of strings  
*Required:* no  
*Default:* unset, so a run may use every relay it lists  
*Applies to:* `webrtc`

The TURN and WebSocket relays this party may use, among your own [`turn`](#connectionturn) entries and [`websocket_relay`](#connectionwebsocket_relay) and the [`invitation_relay`](#connectioninvitation_relay) an acceptance wrote. Each entry is a host, with a port when given: `relay.example.org`, `relay.example.org:443`, or `[2001:db8::1]:3478`.

- **How an entry matches a url.** An entry matches a TURN or WebSocket relay url whose host it matches, ignoring letter case and a trailing dot, on the port it names when it names one. A url that names no port is on its scheme's default port: 3478 for `turn:`, 5349 for `turns:`, and 443 for `wss:`. A host entry matches the `turn:` and `turns:` forms of that host and every `transport`. No name is resolved: an entry naming an address does not match a url naming a host. An entry with a scheme, a user, a path, or a port outside 1 to 65535 is refused at parse.
- **What it decides.** A CLI run lists only the TURN and WebSocket relay urls an entry names, so it allocates on, presents its credential to, and enrolls at the `registrar` of only the relays the setting keeps. An invitation it creates names only the url-only `turn` entries and the `websocket_relay` the setting keeps. An empty list keeps no relay. STUN servers are not relays, and the setting does not change them.
- **When it keeps no relay.** A run whose every TURN url the setting leaves out continues without a relay and logs a line naming the urls left out and the remedy: add the host of a relay to the setting, or remove it. The line is informational where the connection lists a `stun` url. Where it lists none, the line is a warning that also names the default STUN server.
- **What it does not decide.** It does not filter your partner's candidates: your partner's side can still connect through a relay the setting leaves out, and that relay then learns your network address. A run registers its rotated relay key at your own [`relay_registrar`](#connectionrelay_registrar) whatever the setting keeps.
- **What it reports.** Each run states the relay urls it keeps and the ones it leaves out. The review before you accept an invitation into a configuration that sets it marks each of the invitation's relay urls `kept by connection.allowed_relays` or `left out by connection.allowed_relays`. [`alcove relay check`](CLI.md#checking-the-relay-of-a-webrtc-exchange) contacts no relay it leaves out, and names each as left out.
- **When a run does not connect.** The failure names the relay urls the setting left out and the remedy: add a host both sides can reach, or remove the setting ([WHEN_A_RUN_FAILS.md](WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect)).

> **In the browser.** The web app applies the same entry form and matching under Allowed relays: on a saved exchange's page, where it is exported and imported as `connection.allowed_relays` ([MANAGED_EXCHANGE.md](MANAGED_EXCHANGE.md#the-relays-a-saved-exchange-may-use)), and on the review of an invitation being accepted or created ([WEB_APP.md](WEB_APP.md#allowed-relays)). It also leaves out the site's default relay ([DEPLOYMENT.md](DEPLOYMENT.md#the-default-relay)), whose registrar a run then does not contact.

```yaml
connection:
  allowed_relays:
    - relay.example.org
    - backup-relay.example.org:443
```

### `connection.relay_registrar`

*Type:* object  
*Required:* no  
*Applies to:* `webrtc`

The registrar of the relay your own [`turn`](#connectionturn) entries name, when that relay runs the reference registrar ([infra/relay/README.md](../infra/relay/README.md#the-registrar)). The relay accepts credentials derived from the relay key it holds for the exchange, and that key changes each time the shared secret rotates, so after each run that rotates it `alcove exchange` registers the key derived from the new secret at this registrar, signed with the key being replaced. The registration lapses after [`authentication.token_max_age_days`](#authenticationtoken_max_age_days) days, or never where that is unset, and each run renews it.

It holds no credential. The relay-owner token is asked for once, by `alcove relay enroll`, which enrolls the exchange before its first registered run and is the recovery when the registrar holds a key no run has any more ([CLI.md](CLI.md#registering-the-relay-key-at-your-relay)). The token is never written to the configuration or the key file.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `url` | string | yes | The registrar's `https://` address: a host and an optional port. Host case, a default port (`:443`) and a trailing `/` are normalized away; a path, query, fragment, user, or port 0 is refused, an empty `?` or `#` included |
| `exchange_id` | string | yes | The id the registrar holds this exchange's key under: 1 to 128 of `A-Z`, `a-z`, `0-9`, `.`, `_`, and `-`, not starting with `-`, not starting with `alcove-verify-`, and holding no run of 64 hex characters. The registrar's refusals let anyone learn whether an id is enrolled, so choose one that reveals nothing about either party; an invitation naming your [`websocket_relay`](#connectionwebsocket_relay) names this id beside it |

It requires a `turn` entry that sets no `username` or `credential`. A run registers here whether or not it also lists the relay an invitation named ([`invitation_relay`](#connectioninvitation_relay)), since it lists your own `turn` entries either way.

```yaml
connection:
  turn:
    - url: "turns:relay.example.org:443?transport=tcp"
  relay_registrar:
    url: "https://registrar.example.org"
    exchange_id: "q3-linkage-7f2c"
```

### `connection.websocket_relay`

*Type:* string  
*Required:* no  
*Applies to:* `webrtc`

The `wss://` address of a [WebSocket relay](DESIGN.md#websocket-relay) your side runs: a relay for networks whose inspection stops WebRTC and TURN, which pairs the two parties of one exchange and forwards their messages unread. It holds no credential: each run proves the exchange's relay key to the relay with a proof made from the shared secret, so a run with no shared secret is refused before it dials (exit 64).

- **Form.** A `wss://` url naming a host, an optional port, and the relay's path, such as `/relay`, written in the form the URL parser gives back, except that a url with no path may leave off its trailing slash: a lowercase host, no `:443`, and no tab, newline, backslash, or percent-encoding the parser would change. A user, a query, a fragment, port 0, or another scheme is a usage error (exit 64), and so is a url in another form, whose message names the form to write.
- **The exchange id.** The relay looks the exchange's key up by the id it is enrolled under: the `exchange_id` of [`relay_registrar`](#connectionrelay_registrar) where that is set, and otherwise the id derived from the shared secret that an enrollment without a token uses ([RELAY_CREDENTIALS.md](spec/RELAY_CREDENTIALS.md#enrolling-without-a-token)). A url the [`invitation_relay`](#connectioninvitation_relay) an acceptance wrote names too takes the id the invitation names for it instead. The relay reads the key table that enrollment wrote ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#the-key-table)).
- **When a run uses it.** A run dials it as it starts waiting for your partner, and moves the exchange onto it only when no WebRTC path opens or your partner's side has already moved there, logging which path carried the exchange ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#falling-back-to-the-websocket-relay)).
- **In an invitation.** An invitation you create names it as its relay's `websocket` url where [`allowed_relays`](#connectionallowed_relays) keeps it, with the `exchange_id` of [`relay_registrar`](#connectionrelay_registrar), where that is set, as its `websocket_exchange_id`, so your partner's run proves under the id the relay holds the key under. Your partner's acceptance keeps both in their [`invitation_relay`](#connectioninvitation_relay). A run lists yours before the one an invitation names, a url both name listed once.

```yaml
connection:
  turn:
    - url: "turns:relay.example.org:443?transport=tcp"
  relay_registrar:
    url: "https://registrar.example.org"
    exchange_id: "q3-linkage-7f2c"
  websocket_relay: "wss://wsrelay.example.org/relay"
```

### HTTP service authentication (`auth`)

The `server.provision` object accepts an optional `auth` sub-object. Exactly one authentication method may be specified. `username` and `password` must appear together; neither is valid alone.

| Field | Type | Description |
|-------|------|-------------|
| `bearer` | string | Bearer token; `@`-file recommended |
| `username` | string | Username for HTTP Basic authentication |
| `password` | string | Password for HTTP Basic authentication; `@`-file recommended |

```yaml
connection:
  channel: sftp
  server:
    host: sftp.example.org
    provision:
      host: wake.example.org
      auth:
        bearer: "@/run/secrets/wake.key"
```

### `connection.options`

*Type:* object  
*Required:* no

Channel-agnostic and channel-specific tuning parameters. An SFTP-only field on a `filedrop` connection draws a configuration warning; an SFTP and shared-folder field on a `webrtc` connection is refused as an unrecognized key.

#### Shared options

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `peer_timeout_ms` | integer | 3600000 | Milliseconds to wait for the partner to arrive at the rendezvous; a partner that never arrives ends the exchange with a transport error. It bounds arrival only; once the partner is present, silence is bounded by `inactivity_timeout_ms`. The effective limit is the minimum of this and the remaining shared-secret lifetime. A positive integer of at most 2147483647 (about 24 days). The 3600000 default is for `sftp` and `filedrop`; on `webrtc` an absent field leaves the transport's own 600000. On `webrtc` the budget is checked as each connection attempt starts, so a partner whose offer arrives up to 30000 past it can still be met, and the wait for the data channel to open after both session descriptions are exchanged is a fixed 30000 that neither timeout reaches ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#budgets)). |
| `inactivity_timeout_ms` | integer | 3600000 | Milliseconds a partner that has arrived may send nothing before the exchange fails with a transport error. It is armed afresh for each wait, so it bounds silence, not run length. On `sftp` and `filedrop`, leave it unset for a large exchange: during matching the run then waits longer than the default, for a time set from both parties' record counts ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#the-wait-through-a-partners-psi-step)). A value set here is used as given, so set one only to end a silent partner's run sooner, or to wait longer for a slow computer. On `webrtc`, during matching each sign from the partner that it is still working restarts it, and two minutes with nothing from the partner ends the run, whatever this value is ([WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#the-wait-through-a-partners-psi-step)); the project's WebSocket relay closes a pairing idle for about 2 hours 26 minutes ([WEBSOCKET_RELAY.md](spec/WEBSOCKET_RELAY.md#quotas)), so a longer value there waits no longer. On `sftp` and `filedrop` it also bounds each single operation on the server or folder. A positive integer of at most 2147483647 (about 24 days). `--inactivity-timeout` sets it from the command line. Teardown runs on a short fixed budget of its own, which this value caps only if set lower ([SFTP connection teardown](#sftp-connection-teardown)). |
| `server_connect_timeout_ms` | integer | 30000 | Milliseconds to wait during each connection attempt to the primary exchange server. A positive integer no greater than 2147483647. On `sftp` it bounds each of an attempt's two phases - the handshake and authentication, then the request that opens the SFTP subsystem - so a stalled attempt ends within about twice this value plus a forced-close wait of at most one second. An attempt whose subsystem request goes unanswered for the whole window ends the connection terminally, reporting the phase that timed out. A server that accepts the connection and then answers nothing is re-dialed, unless it went silent during the sign-in, so the whole wait is this value once per attempt plus a second between attempts, `max_reconnect_attempts + 1` attempts: about two minutes at both defaults. For an unattended run whose stated budget should be the whole budget, set `max_reconnect_attempts` to 0. Why it bounds an attempt: [connect-timeout-prior-art.md](notes/connect-timeout-prior-art.md). |
| `max_reconnect_attempts` | integer | 3 | How many times a connection may be re-dialed after a fast transient failure, never after a failed SFTP sign-in, and on `sftp` how many sessions one exchange may lose mid-run before it signs in for each look at the folder -- one setting spending two separate tallies of the same size. What each bounds and how a lost session is charged are in [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery); what to set it to is [below](#setting-max_reconnect_attempts). |

#### Setting `max_reconnect_attempts`

**What it governs on each channel.** On `filedrop` it governs the initial connect alone, retrying a fast transient such as the share's permissions still settling, each attempt bounded by `server_connect_timeout_ms`. A share that is not there yet, or a path naming something other than a folder, fails at once with exit 66 or 64 (see [Exit codes](WHEN_A_RUN_FAILS.md#exit-codes)). On `sftp` the same number also sets how many sessions one exchange may lose mid-run while it holds one session: a clean session drop (typically a server-enforced session or idle limit) is re-dialed with the pinned host key and stored credentials and the interrupted operation re-issued. The two tallies are separate counters. In a browser party's run it bounds the sessions lost and the tries after each, not the first connection ([limits of the browser path](DEPLOYMENT.md#limits-of-the-browser-path)).

**At the last session it may lose**, the run does not end: from then on it works as if [`connection_per_poll`](#sftp-only-options) were set, signing in for each look at the folder, and looks less often unless your own interval is already longer. One information line says so. It is the third lost session at the default and the first at `1`. Every lost session counts, whether its re-dial succeeded or failed; the count does not reset on progress, does not apply in `connection_per_poll` mode, and is not charged for the teardown abort-marker write. Once the run has switched, it loses any number. Specified in [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md#the-switch-to-a-session-for-each-poll).

**Zero** means connect once without a dialing retry, and treat the first mid-run drop as terminal: the run ends with exit 64, naming this setting and `connection_per_poll`.

**A failed sign-in is not retried.** When the SFTP server refuses the password or key, the run stops at that first refusal and exits 69, whatever this setting is, since repeated refusals can lock the account. The run stops in the same way when the server closes the connection during the sign-in or does not finish it in time, since some servers refuse a credential that way; a network that drops the connection in that moment stops the run too. That holds at the first connection and at any reconnection. Check the credential, then run again: a run reads its credential once, at its start. A server that cannot be reached, or that closes the connection before the sign-in begins, is still tried again.

**What else no budget re-dials:** a key exchange the host's crypto provider cannot perform ([Key-exchange algorithms and the host's crypto provider](#key-exchange-algorithms-and-the-hosts-crypto-provider)), a fatal protocol error, a rejected host key, a private key this machine cannot sign with, such as one in a damaged file, the two peer waits (`peer_timeout_ms`, `inactivity_timeout_ms`), a `filedrop` connect that reaches its per-attempt timeout, and an `sftp` dial whose subsystem request goes unanswered. A dial that times out before the sign-in begins is retried ([TRANSPORT_LIVENESS.md](spec/TRANSPORT_LIVENESS.md#connect-probe-bound)).

#### SFTP and shared-folder options

These options apply to both `sftp` and `filedrop` channels.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `poll_interval_ms` | integer | 5000 on `sftp`, 250 on `filedrop` | Milliseconds between checks for the partner's uploaded file. A positive integer no greater than 2147483647. Every wait for the partner's next file costs up to one interval, and an exchange makes many; on a small exchange it sets the pace, six to ten intervals per linking key ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#poll-interval-and-step-pace)). The `sftp` default stays within SFTP servers' anti-flood limits; lower it (for example to 100 ms) for CI or a demo against a controlled server. The `filedrop` default is shorter because a shared folder has no server to flood. The `--polling-frequency` CLI flag overrides it for a run and accepts a sub-second value such as `100ms` (see [CLI configuration](CLI.md#configuration)). |
| `timestamp_in_filename` | boolean | false | When `true`, each outgoing message filename also encodes a UTC timestamp and a per-session sequence number (see [Message filenames](#message-filenames)), for filename-based logging where a sync tool stamps files with the transfer time. |
| `lockless_rendezvous` | boolean | false | When `true`, the rendezvous uses an ack-handshake barrier (`<id>-hello-<bytes>.json` plus a zero-length [acknowledgment marker](#acknowledgment-markers) `<myId>-<peerId>-hello-<bytes>-ack.json`) instead of the default atomic lock-file race (`<id>-hello-<bytes>.json` + `<peer1>-<peer2>-lock.json`). Required on sync-mediated transports that lack atomic exclusive-create or deletion visibility, such as a cloud sync service reconciling two local mirrors. Both parties must set it identically; the setting is advertised in the hello, and a mismatch fails at rendezvous naming each side's setting ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#bilateral-configuration-detect-and-fail)). The sync glob in lockless mode is `<myId>-*` (upload) / `<partnerId>-*` (download), which excludes in-flight `temp-*.tmp` writes. |
| `peer_id` | string | - | A stable, readable identifier for this party, in every filename it writes and so in server-side logs and transcripts; a stable id also makes this party's runs linkable to each other in the partner's logs. Unset, a UUID is generated per run. **Set it only where a file transfer routes files by a fixed name prefix**, on a schedule too: a killed run's hello under it can stop every later run of yours until you delete it (see [Directory exclusivity](#directory-exclusivity)). With `retain_files` it needs fields, such as `site-%Y%m%d%H%M%S`, so each run writes new file names. Requires `timestamp_in_filename: true`. The two parties' ids must differ, and neither may be the other's id extended by `-` (`"site"` and `"site-2"` are rejected at rendezvous; see [FILE_SYNC.md preconditions](spec/FILE_SYNC.md#preconditions-for-a-correct-exchange)). Spaces and `-` are permitted. At most 211 bytes of UTF-8, and the two ids together must keep every file name within 255 bytes. `"temp"` is reserved. A `/` or a NUL character is refused, and so is a `._` at the start. The characters Windows NTFS does not take in a file name (`<`, `>`, `:`, `"`, `\`, `|`, `?`, `*`) are not validated and may fail at the transport layer. It may hold fields Alcove fills in for each run (`%Y`, `%m`, `%d`, `%H`, `%M`, `%S` from the UTC date and time, `%K` for 16 random hex characters, `%%` for a literal `%`), for a partner's file transfer that never passes the same file name twice; the rules above then apply to each run's id. See [Fields in `peer_id`](#fields-in-peer_id). |
| `retain_files` | boolean | false | When `true`, no exchange file is deleted as a protocol step: the receiver writes an [acknowledgment marker](#acknowledgment-markers) for each message it consumes, the sender gates its next write on that marker, and the shared folder becomes a permanent transcript. For a transport that does not propagate deletions, or for an auditable record of what flowed each way. Mechanics: [FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#two-orthogonal-mode-axes); what to set beside it: [below](#setting-retain_files). |
| `ignore_files_older_than_ms` | integer or `"infinite"` | this side's `peer_timeout_ms`; on an online `alcove invite` its wait, at most 15 minutes | With `retain_files` only, and otherwise [not used](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use): a run ignores an unanswered hello, your partner's or one an earlier run of yours left, once it is older than this, so the run can start; a younger one of your partner's is taken as a partner waiting now. Unset, a first `alcove accept` meets your partner's youngest at any age and ignores the others. One under your own configured `peer_id` is never ignored. A positive integer of milliseconds, at most 2147483647 (about 24 days), or `"infinite"` to never ignore one; 0 is refused. The `--ignore-files-older-than` CLI flag overrides it for a run. See [Directory exclusivity](#directory-exclusivity). |
| `write_without_renaming` | boolean | false | When `true`, this party writes every exchange file directly under its final name, instead of writing a temporary `temp-*.tmp` file and renaming it into place. For a server that does not allow renames. Safe only where the shared folder never passes a file to your partner while it is still being written; see [below](#setting-write_without_renaming). The `--write-without-renaming` CLI flag sets it for one run. |

#### Fields in `peer_id`

Some file-transfer systems between two organizations route files by a fixed name prefix and drop any file whose name they have passed before. With a stable `peer_id`, the hello and abort files of every run have the same names, so from the second run on the partner never sees them. Fields in `peer_id` give each run its own id, while the text you write before the first field starts every file name this party writes, so a prefix rule on that text matches them all.

**The fields.** Everything else in `peer_id` is written as is, and a `peer_id` with no `%` is used exactly as written.

| Field | Fills in |
| --- | --- |
| `%Y` | the four-digit year |
| `%m`, `%d` | the two-digit month and day |
| `%H`, `%M`, `%S` | the two-digit hour, minute and second |
| `%K` | 16 random lowercase hex characters |
| `%%` | a literal `%` |

The date and time are UTC whatever the machine's time zone, read once when the connection opens. Alcove fills the fields in only then, never when it reads or writes the configuration, so a saved `alcove.yaml` keeps `peer_id` as you wrote it. No other `%` field is accepted; there are no environment variables, user names or host names.

**Examples.**

- `peer_id: agency-a_%Y%m%d-%H%M%S` gives ids such as `agency-a_20261028-020000`. Two runs that start within the same second get the same id.
- `peer_id: agency-a_%Y%m%d-%K` gives ids such as `agency-a_20261028-3f9a0c1d2b4e5f60`. The random field alone keeps about 5 million runs (one a minute for ten years) apart, with about a one-in-a-million chance that any two share an id; the derivation is in [FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#per-run-peer-id).

In `alcove.yaml`, quote a `peer_id` that starts with `%`: YAML refuses an unquoted value that does. On the command line, `--peer-id` takes the same fields; a crontab line writes each `%` as `\%`, since cron reads a bare `%` as a line break.

**What is checked when the configuration loads.** The run is refused (exit 64), naming the problem, when `peer_id` holds a `%` field not in the table or a single `%` at the end, holds a `/` or a NUL character, starts with `._`, or is longer than 211 bytes with its fields filled in. The console's own name field takes no fields; a configuration it opens may hold them, and is then refused if the filled-in name would not fit that field: more than 64 characters, or a character other than ASCII letters, digits, spaces, `-` and `_`.

**A killed run's hello.** Fields do not avoid the start-up stop over a leftover: a hello whose id matches `peer_id` with any values in its fields is refused as this party's own (see [Directory exclusivity](#directory-exclusivity)).

**The two parties' ids.** Neither party's id may fit the other's pattern: the other's `peer_id` with any values in its fields, or the `peer_id` as written when it has none. That usually comes from both parties setting the same `peer_id`. Each party then takes the other's hello for its own leftover, and the exchange cannot start:

- A run that finds the partner's hello at start-up refuses it (exit 64). The message gives the steps for a leftover first, then names a shared `peer_id` as the cause if the refusal comes back.
- A run that sees the partner's hello arrive later under a file name different from its own skips it and stops at the peer timeout. The timeout message names the skipped file and the same cause. When both parties write the same file name (the same `peer_id` with no fields, both starting before either hello exists), the partner's hello looks like this run's own and the timeout message is the plain one.

Give one side a `peer_id` with different text, not only different fields. Removing the hello or re-running with `--sweep-exchange-files` deletes the partner's hello and leaves the two ids matching.

**The partner's view.** The partner sees, logs and adopts the full id of each run. The id-pair rules apply to the full ids: if your id is the partner's id followed by `-` and more text, both parties refuse the pair at rendezvous, as with any two ids. The text before the first field links your runs in the partner's logs, as a stable `peer_id` does.

#### Setting `retain_files`

**What has to be set beside it.** Retain mode requires `timestamp_in_filename: true`, so messages from one party do not share a filename, and `lockless_rendezvous: true`, since lock rendezvous deletes files. The CLI `--retain-files` flag sets both when they are not already set.

**Both parties set it, and a difference fails the run.** Each party advertises its value in its hello, and a difference fails fast with both sides named, as for `lockless_rendezvous` ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#bilateral-configuration-detect-and-fail)). When both flags differ at once, the error names the `retain_files` mismatch.

**Your partner is told before they consent.** An invitation created with retain mode on declares it, and the accepting party's acceptance display shows the retained transcript. The declaration sets nothing on the accepting side, which configures its own half here ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#retain-mode-declaration-on-the-token)).

**A later exchange may reuse the directory.** Its run ignores the files an earlier exchange left and deletes none of them; each run must write new file names, so a stable `peer_id` needs fields in it. See [Directory exclusivity](#directory-exclusivity). A rendezvous that fails before it completes clears its own files.

#### Setting `write_without_renaming`

**When to set it.** Each exchange file is normally written under a temporary name and renamed to its final name, so your partner never sees an incomplete file. Some servers do not allow renames, such as an SFTP server in front of a service-synced network share; there every run fails at the start with an error that the file just written could not be renamed. Turn this option on (or pass `--write-without-renaming`) for that server.

**What you are vouching for.** A file is visible under its final name while it is still being written. Turn it on only where the shared folder never passes a file to your partner in that state, such as a synced share whose sync service does not copy a file while it is being written. Alcove cannot check this. A run with the option on states it in a notice before it connects, and in its pre-run display.

**It is your setting alone.** Your partner need not set it, and nothing you send states it.

**Limits.** A run killed while writing its hello can leave an incomplete `<id>-hello-<bytes>.json`; the next run's start-up check fails on it, and `--sweep-exchange-files` clears it. Whether a sync service delays a directly written file more than a renamed one has not been measured.

How each file is read safely without the rename: [FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#writing-without-renaming).

#### SFTP-only options

These options apply to the `sftp` channel only. Setting one on `filedrop` (which holds no session) or any other channel is accepted but has no effect, and the CLI notes that it is ignored.

| Field | Type | Default | Description |
|-------|------|---------|-------------|
| `connection_per_poll` | boolean | false | When `true`, a fresh SFTP session is opened at the start of each poll cycle and released before the loop goes idle again, instead of holding one session for the whole exchange. Because each cycle's session then needs only survive that cycle's seconds, the poll loop ordinarily does not reach a server's maximum-session-duration or idle cap. If every attempt to reconnect fails for as long as `inactivity_timeout_ms` while the run waits for a message from the partner, the exchange ends. A failed sign-in at any poll ends it at once, so that repeated tries do not lock the account; a password changed while the run waits needs a new run. When to set it is below; the session model it runs under is in [FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#session-lifetime-across-an-idle-boundary), and what a run counts and warns about in [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery). |

**When to set `connection_per_poll`.** A run that keeps losing its session takes this up by itself ([above](#setting-max_reconnect_attempts)). Setting it has the run work so from the start, and at the poll interval you choose. Set it when the partner's SFTP server enforces a session-lifetime limit you cannot change and a single exchange spans many idle poll gaps -- a slow peer that reconciles the directory only occasionally, so an exchange lasts hours. Pair it with a minutes-scale `poll_interval_ms`: the mode pays a full SSH handshake every cycle, negligible at a long interval and wasteful at a short one, so a sub-minute interval draws a CLI warning, as does the `--connection-per-poll` flag with no long `--polling-frequency`.

It is a local choice: the two parties may set it differently. The rendezvous wait, and a boundary reached while one of this side's operations is unsettled, still hold a session under the mode; a server cap that cuts either is re-dialed. Leave it unset against a server with no session cap. The server limits themselves are in [DEPLOYMENT.md](DEPLOYMENT.md#server-enforced-session-limits). A browser party takes this setting from an imported exchange file ([limits of the browser path](DEPLOYMENT.md#limits-of-the-browser-path)).

#### SFTP connection teardown

Some SFTP servers accept the client's disconnect and then leave the connection half-open. In both session modes, past a short fixed teardown bound, Alcove closes the connection from this side and the command finishes normally. At the end of a run you may see, at most once:

- An informational line naming what left the connection open and stating that this side closed it. It changes neither the results nor the exit code.
- A warning in its place when this side could not close it either, or an informational line when this build has no way to close it. The connection is then left to the operating system and the command may not exit on its own.

Neither is the mid-exchange release line `connection_per_poll` can draw, which names an idle boundary in the middle of an exchange. Specified in [SFTP_SESSION_RECOVERY.md](spec/SFTP_SESSION_RECOVERY.md#sftp-mid-exchange-session-recovery).

#### Message filenames

On the `sftp` and `filedrop` channels each party writes its outgoing messages as files in the shared folder, and the partner polls for them. A message is the digit-terminal case of the [filename grammar](#filename-grammar) that is not a control file. Two shapes exist, selected by `timestamp_in_filename`.

With `timestamp_in_filename` unset (the default), the format is:

```
<id>-<byteCount>.json
```

With `timestamp_in_filename: true`, the filename additionally holds a timestamp and counter:

```
<id>-<YYYYMMDDTHHMMSS>-<NNN>-<byteCount>.json
```

`<YYYYMMDDTHHMMSS>` is the UTC write time in compact ISO 8601 form (Windows-safe, and sorting by time). `<NNN>` is a per-session counter from `000`, zero-padded to three digits, widening only after the 1000th message of a session.

Unless [`write_without_renaming`](#setting-write_without_renaming) is set, each file is written under a temporary `.tmp` name and renamed to its final `.json` name once complete. Handshake files (`<id>-hello-<bytes>.json`, `<peer1>-<peer2>-lock.json`, and the rendezvous [acknowledgment marker](#acknowledgment-markers)) are separate from message files ([FILE_SYNC.md](spec/FILE_SYNC.md)).

#### Acknowledgment markers

An acknowledgment marker is a zero-length file the receiver writes to signal that it has taken a message or a hello, in place of deleting it. Two kinds exist and they share one shape: under `retain_files: true` the receiver writes one after consuming each message, and under `lockless_rendezvous: true` each party writes one for the peer hello it has seen. Its terminal segment is the `ack` type word rather than a digit string, so it is never mistaken for a message even though a consumed message's `<NNN>` and `<byteCount>` appear mid-name:

```
<receiverId>-<senderId>-<YYYYMMDDTHHMMSS>-<NNN>-<byteCount>-ack.json   # a consumed message
<myId>-<peerId>-hello-<bytes>-ack.json                                 # a peer hello
```

Each is named after the file it acknowledges, prefixed with the id of the party that wrote it, so the two parties' markers never collide.

Under `retain_files`, the directory accumulates each message and its ack on every transport, SFTP included, as a durable transcript, together with the hellos and acks of a completed rendezvous. Nothing in the protocol cleans it up; retention, rotation, and archival are the operator's.

How the marker is constructed and gated on, and the retain-mode close-time behavior, are part of the transport state machine and are specified in [FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#phase-2----message-loop-retain-mode).

#### Directory exclusivity

The shared folder (SFTP path or local filedrop path) must be **dedicated**, for protocol-grammar files, to a single active exchange between exactly two parties. Another exchange's files that appear during a session draw a warning, and the exchange goes on. A message file another process writes under your partner's id can still stop it. Separate concurrent exchanges must use separate directories. What the SFTP server must and must not do to the folder is in [DEPLOYMENT.md](DEPLOYMENT.md#sftp-server).

**Foreign (non-protocol) files are tolerated.** A file whose name does not match the protocol grammar - an unrelated file, or a sync tool's conflict copy or partial download - does not stop the exchange. Foreign files present at session start are ignored for the session. One that first appears mid-session draws one warning naming the file and the folder, and the exchange goes on: something else may be using the folder. The protocol never deletes a foreign file. A file whose name starts with `._`, which macOS adds beside each file on some network shares, is always foreign and draws no warning, so a `peer_id` that starts with `._` is refused. Foreign files, these included, count toward the 8,192 entries past which a run refuses the folder. A file whose name matches the message grammar (`<peerId>-<digits>.json`) is treated as a protocol message and rejected.

**Every exchange starts from a fresh directory, or a retain directory.** Before a run begins, the directory must hold no protocol files except at most one peer hello, the file a partner who arrived first leaves. Foreign files do not count. In retain mode the files an earlier exchange left also do not count, as below.

**A retain directory may be reused.** With `retain_files`, a run ignores the files an earlier exchange left in the folder, and never deletes them: messages, acknowledgment markers, abort markers, and every hello that has an acknowledgment named after it. None of them is read as part of this exchange. The run logs how many it ignored and the age of the youngest. A partner hello with no acknowledgment may be a partner who is waiting now, so it is ignored only once it is older than `ignore_files_older_than_ms`, which defaults to this side's own peer timeout, or on an online `alcove invite` to its wait, at most 15 minutes; where that is unset, a first `alcove accept` meets the youngest such hello at any age and ignores the others. With separate inbound and outbound folders, an unanswered hello in the outbound folder stops the run until it is that old too, and is ignored after that unless it is under your own `peer_id`. An earlier run of yours can have left it, or it is the current file of a partner who uses that one folder ([one folder against two](WHEN_A_RUN_FAILS.md#one-side-on-one-folder-the-other-on-two)). Anything else of the protocol's, such as a lock file, is still refused. Two things to set:

- **Give each run new file names.** A run whose names an earlier exchange already used stops with an error naming the file, because its files could be taken for the earlier ones. The default per-run id gives new names; for a stable [`peer_id`](#fields-in-peer_id), put fields in it, such as `site-%Y%m%d%H%M%S`, rather than a fixed id. Both parties need this.
- **Give both sides the same peer timeout.** A partner whose run started longer ago than this side's `ignore_files_older_than_ms` looks like an earlier exchange's. If this side then times out waiting (exit 69), the message names the file it ignored and its age; raise `ignore_files_older_than_ms`, or give both sides the same peer timeout. On an online `alcove invite`, run it again instead: a file that old cannot be an answer to its invitation. A server clock running behind, or a transfer that keeps a file's original time, can make a file look older than it is in the same way ([FILE_SYNC_MODES.md](spec/FILE_SYNC_MODES.md#reusing-a-retain-mode-directory)).

**Recovering a contaminated or reused directory (CLI only).** After a crashed run, or a bilateral-mode mismatch that left protocol files behind, the guard refuses the next run (exit 64), naming the directory, the number of files, and as many names as fit. Check that neither side, nor any other exchange, is using the directory. If your partner's run is still waiting, ask them to stop it, or wait for it to end: its `inactivity_timeout_ms`, usually an hour, or longer while it matches large files. Then run one side, once, with `--sweep-exchange-files` before the other starts. Where the files include an acknowledgment that an exchange with `retain_files` kept, the message names no sweep: they may be a record of that exchange, so agree on an empty folder that you both change to, or move the files away once you both agree that nobody needs them there. In retain mode the sweep is refused, so delete the listed files. There only the lock file, the joining sentinel and the unanswered hello below are refused; the rest are ignored, as above. What the leftover kinds mean:

- **A lock file (`-lock.json`), a joining sentinel (`-joining-<bytes>.json`), a message, or a hello under your own `peer_id`:** a previous exchange was ended by SIGKILL, an out-of-memory kill, or power loss before its cleanup ran.
- **An ack marker (`-ack.json`):** a crashed lockless rendezvous. If a live lockless peer may still be mid-rendezvous, wait for it to complete or time out before clearing the directory.

| Flag | Effect |
| --- | --- |
| `--sweep-exchange-files` | Deletes every protocol file (this party's and the peer's) and starts a fresh exchange. Foreign files are left untouched, and the interrupted run is not resumed. Refuses a directory that may hold a retain-mode transcript |
| `--force-retain-sweep` | With `--sweep-exchange-files` only: also clears a retain-mode transcript, permanently discarding it |

Both flags are CLI-only and apply to one invocation; they are not `connection.options` keys and cannot be set in `alcove.yaml`. What the sweep deletes and refuses: [FILE_SYNC.md](spec/FILE_SYNC.md#the-five-enforcement-sites).

**If both parties sweep, expect a failed round, then retry.** `--sweep-exchange-files` asserts that no other session is using the directory, which the protocol cannot check. When both parties sweep, one deletes files the other has just written and neither run finishes; in the default mode each timed-out run names this as a likely cause. Until then one run can wait for `inactivity_timeout_ms` and the other for `peer_timeout_ms`, one hour each by default, but you can stop both with Ctrl-C and let them finish closing instead. The failed runs leave the directory clear, so run again from both sides with no sweep flag, after resolving any sweep that reported it could not delete every file. To skip the failed round, one party sweeps and stays in the exchange, and the other starts afterwards with no sweep flag; no log line marks when that is safe, so the operators agree on the order and check the directory (the named leftovers gone, a single hello present). See [FILE_SYNC.md](spec/FILE_SYNC.md#invariants).

**An abort marker needs no flag.** A run with a shared secret that fails or is stopped after the partner handshake leaves `<id>-abort-<bytes>.json` so the waiting partner fails fast instead of sitting out its inactivity timeout. In the default mode the next run in the directory clears it at start-up, whichever party left it. In retain mode the next run ignores it with the rest of the transcript. If the partner may still be running that exchange, let it poll once before you retry, or it sits out its full inactivity timeout. See [FILE_SYNC.md](spec/FILE_SYNC.md#file-taxonomy).

**A failed rendezvous leaves no leftover.** A party whose rendezvous fails before it completes removes its own hello and acknowledgment, in either mode, so retry into the same directory. A bilateral-mode mismatch leaves both hellos, so each party reads the other's setting, and a run killed outright never reaches its cleanup ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#phase-1----terminal-rendezvous-failure)).

**A hello left by a killed run.** Unless you set [`peer_id`](#sftp-and-shared-folder-options), the party id is fresh per run, so the next run reads a killed run's `<id>-hello-<bytes>.json` as a partner's hello and cannot succeed:

- **Default (lock) rendezvous.** The run fails in the key exchange, naming the leftover as the likely cause, and consumes it; re-run. It fails only after `inactivity_timeout_ms`, one hour by default, but you can stop it with Ctrl-C, let it finish closing, and re-run at once.
- **`lockless_rendezvous` (and therefore `retain_files`).** The run fails well inside the peer timeout, naming the file, and never deletes it. Re-run first: a slow partner completes the re-run, while residue fails it again. Then delete the named file or pass `--sweep-exchange-files`. With a `peer_timeout_ms` under about 30 seconds, or a handful of poll intervals, the check does not arm and the run reports the ordinary peer timeout ([FILE_SYNC_RUN.md](spec/FILE_SYNC_RUN.md#phase-1----entry-present-peer-hello)). In retain mode the file is ignored instead once it is older than `ignore_files_older_than_ms`, except that where that is unset, a first `alcove accept` meets the youngest such hello at any age. Where it chose that file among several, a re-run does not help: ask your partner to stop their run, delete all files ending in `-hello-<bytes>.json` in your folder or folders if no other exchange uses them, ask your partner to start again, then accept again, with any new invitation.

With `peer_id` set, with or without [fields](#fields-in-peer_id) in it, the leftover holds your own id, so your run refuses it at start-up by name. How that ends:

- **Default (lock) rendezvous.** Your partner's next run consumes the file and fails, and the run after that completes. Where only your side runs, every run is refused; with no `peer_id`, one fails and clears it.
- **`lockless_rendezvous` without `retain_files`.** Nothing clears the file, with or without `peer_id`: delete it or sweep.
- **`retain_files`.** Every later run of yours is refused until you delete the file. With no `peer_id`, the file is ignored once it is older than `ignore_files_older_than_ms`, and the runs complete again.

Do not put `--sweep-exchange-files` on a schedule; an unattended run cannot assert on every invocation that no other session is using the directory.

#### Filename grammar

Every protocol file on `sftp` and `filedrop` channels is named `<id>-...-<token>.json`, where `<token>` is the final `-`-delimited segment before `.json`. Every file with contents ends its name with its byte count, and every other file is zero-length:

- If `<token>` is all digits, it is the file's declared byte count. The segment before it tells the two kinds of such file apart. Parsing is right-anchored so a party id containing hyphens does not affect extraction.
  - If that segment is `hello`, `joining`, or `abort`, the file is a **control file with contents**: the rendezvous hello `<id>-hello-<bytes>.json`, the lock-path joiner-arrival sentinel `<id>-joining-<bytes>.json` (briefly present while the joiner deletes the peer hello and renames the sentinel to its own hello), or the marker `<id>-abort-<bytes>.json` a party whose run failed or was stopped leaves for its partner, described under [Directory exclusivity](#directory-exclusivity) above.
  - Otherwise the file is a **message** (see [Message filenames](#message-filenames)).
- Otherwise `<token>` is a **type word** naming a zero-length file: `ack` (see [Acknowledgment markers](#acknowledgment-markers)) or `lock` (the rendezvous tiebreaker `<peer1>-<peer2>-lock.json`, created in lock mode -- the default `lockless_rendezvous: false` -- when both hellos coexist and one party wins the atomic exclusive-create race; both sides encode the two ids in hello-filename order so they reconstruct the same name).

A control file is never read as a message, and a message ack's mid-name `<NNN>`/`<byteCount>` digits do not route it as a message.

The receiver reads a file only once its on-disk size reaches the byte count its name states, so a partially synced file is never consumed prematurely. A file larger than its name states is refused: a message or hello ends the run; an abort marker listed larger than its name is not believed, and one found larger while being read ends the run as a message does.

#### Moving files out of the folder

An operator who runs a tool that moves files out of the shared folder -- to archive them, or to pass them on -- can tell from a file's name and size alone whether Alcove has finished writing it. This holds whether or not [`write_without_renaming`](#setting-write_without_renaming) is set.

- **Which files.** Every file whose name ends in `.json` and starts with either party's id.
- **When one is complete.** A name ending in `-<digits>.json` is complete only when the file's size in bytes equals that number, so an empty or shorter file under such a name is still being written. Any other `.json` name (an acknowledgment marker or the rendezvous lock) is always zero-length and always complete. The pattern `-([0-9]+)\.json$` matches every name that states a byte count and captures that number; a plain glob cannot require digits only, and `*-[0-9]*.json` also matches an acknowledgment marker. Use the regular expression, or an extended glob (`*-+([0-9]).json` in bash with `extglob`, `*-<->.json` in zsh).
- **Never move a `temp-*.tmp` file.** Without `write_without_renaming`, each file is first written under a temporary name, `temp-<uuid>.tmp` or `temp-hello-<uuid>.tmp`, and renamed to its final name only once complete, so a final name always holds a complete file. A temporary name has no byte count and is not complete until it is renamed.

### `connection.provider_options`

*Type:* object  
*Required:* no  
*Applies to:* `sftp` (accepted on `webrtc` but inert: no WebRTC transport reads it, held by `npm run check:webrtc-provider-options-unread`; see [WEBRTC_TRANSPORT.md](spec/WEBRTC_TRANSPORT.md#ice))

An opaque key-value map of additional, non-security transport-tuning options for the underlying transport library. Keys and values are defined by the package providing the connection implementation. `@`-file pathing is supported here as well.

Unlike every other map in this spec, the keys here are **not** case-normalized: they are passed exactly as written, so author them in the casing the underlying transport library expects rather than snake_case. For the SFTP channel they are forwarded to `ssh2-sftp-client`, whose options are camelCase.

For the SFTP channel this map is **not** a verbatim passthrough: it is filtered through a default-deny allowlist before reaching `ssh2-sftp-client`. The connection target, credentials, and host-key-verification settings are derived solely from the structured [`connection.server`](#connectionserver) fields and **cannot** be set or overridden here -- so `host`, `port`, `username`, `password`, `private_key`/`privateKey`, `passphrase`, `host_verifier`/`hostVerifier`, `host_hash`/`hostHash`, and the connection-redirecting `sock`/`authHandler` options are all rejected if placed in `provider_options`. Only these benign tuning options are honored:

- `keepaliveInterval`, `keepaliveCountMax` -- SSH-level keepalive cadence.
- `strictVendor` -- ssh2's server-vendor strictness toggle.
- `algorithms` -- accepted, but filtered to its `cipher`, `hmac`, `kex`, and `compress` sub-categories; the `serverHostKey` sub-category is dropped, as host-key-type negotiation is a host-key-trust decision and not operator-overridable here. Each takes a list of algorithm names, which replaces `ssh2`'s defaults, or a map of `append`, `prepend`, and `remove`, which changes them. A name in a list, or under `append` or `prepend`, that `ssh2` does not know fails the run before it reaches the server, with an error naming this setting and the name.

Any other key is [not used](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use), and a value of the wrong type is [refused](spec/EXCHANGE_FILE.md#settings-no-run-can-use). The first includes `readyTimeout`, which Alcove sets from [`connection.options.server_connect_timeout_ms`](#shared-options) and applies again to the subsystem-open phase that follows authentication.

#### Key-exchange algorithms and the host's crypto provider

Alcove withholds from its SSH key-exchange offer every algorithm built on a primitive the running process cannot perform. Today that is X25519, absent from a FIPS-configured OpenSSL provider. Alcove asks the crypto provider rather than looking for a "FIPS mode", so this needs no configuration; on a host that can perform everything, the offer is unchanged. The offer measured in the FIPS image is in [FIPS_SFTP_PROFILE.md](FIPS_SFTP_PROFILE.md#the-default-offer-measured-inside-the-image).

The narrowing also applies to `algorithms.kex` set here:

- If some listed algorithms survive, the rest are dropped with an informational line naming how many and why.
- If **none** survives, the connection is refused with an error. List at least one available algorithm, or remove the setting.
- An **empty** list means "algorithms unspecified": Alcove offers the defaults minus the unavailable ones, and [warns](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use) that the setting narrows nothing.

A server that accepts only algorithms this host cannot perform, such as one restricted to `curve25519-sha256` reached from a host without X25519, fails at the first attempt with an error naming the missing primitive. The remedy is a key exchange enabled server-side, or a different host. [`max_reconnect_attempts`](#shared-options) is not spent on it, and under [`connection_per_poll`](#sftp-only-options) the exchange ends at that cycle with the same error.

---

## Authentication

*Type:* object  
*Required:* no (see note below)  
*Applies to:* all channels (`webrtc`, `sftp`, `filedrop`)

Optional top-level block, a sibling of [`signing`](#signing), holding the partner shared-secret settings. The same shape applies to every channel. It mixes two kinds of field:

- **Secret state loaded at run time** (`shared_secret`, `expires`): read from the key file (`.alcove.key`) into memory before the exchange runs. They never appear in `alcove.yaml`. If `shared_secret`, `sharedSecret`, or `expires` is present in the configuration file, it is [not used](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use); the key file always wins.
- **Operator-policy fields**, set in `alcove.yaml`: today only `token_max_age_days`.

| Field | Type | In `alcove.yaml` | Description |
|-------|------|-------------------|-------------|
| `shared_secret` | string | never; loaded from `.alcove.key` | Shared secret; a base64url-encoded 32-byte value (43 characters). Do not set manually. |
| `expires` | string (ISO 8601) | never; loaded from `.alcove.key` | Expiration of `shared_secret` - an invitation's bounded lifetime or a `token_max_age_days` stamp, enforced identically. Absent when the shared secret does not expire. Do not set manually. |
| `token_max_age_days` | integer (positive) | yes (operator policy) | The shared secret expires after this many days of inactivity (no successful run). See [`authentication.token_max_age_days`](#authenticationtoken_max_age_days). |

The block is validated **strictly**, as the document's top level is: an unrecognized key (for example a misspelled `token_max_age_dayss`) is rejected when the configuration is read, and no exchange runs until it is corrected.

`alcove exchange` requires `shared_secret`: with none in the key file or the configured [key store](#key-store), and no invitation given with `--invitation`, the CLI stops before it connects to your partner. Quick exchanges (the subcommand-less invocation) use no key file and rely on transport-layer authentication. The block itself is never required in a configuration file.

**Provisioning the key file from an invitation.** A configuration downloaded from the web application, like every `alcove.yaml`, holds no shared secret: that is in the key file. An `alcove.yaml` holds a credential, such as an SFTP password, only where one was written into it as a value rather than as an [`@`-file reference](#file-references). Pass `--invitation CODE` to `alcove exchange` (the same invitation `alcove accept` takes) to write your key file from it and run the exchange in one command: the CLI validates the invitation (checksum, schema, and expiry), writes the key file with its shared secret and expiry, and then runs. Use the `@`-file form, `--invitation "@invitation.txt"`, to keep it out of shell history. A malformed or expired invitation fails before anything is written. `--invitation` is refused over a key file at the key path that holds a different key, since the secret rotates after the first exchange; run without it, or re-invite. A key file already holding the key this invitation provided is used as it is. See [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md).

**Rotation.** The shared secret rotates at the terms exchange that follows each successful authentication handshake, before the data exchange: both parties derive the replacement from the handshake's key agreement and a random value from each party, with no extra round trip, and save it one after the other ([The rotation at the terms exchange](spec/SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)). The CLI persists it; a library consumer of `runExchange` persists it through the `store` of its `rotation` option.

| Failure point | State |
| --- | --- |
| Before either party saves it (a failed handshake, or terms that are refused) | The existing secret stays valid |
| After both parties saved it, during the data exchange | Both parties hold the rotated secret and can retry without re-inviting |
| The first party to save cannot persist it (for example a disk-write error) | Normally neither party holds it, and the same command run again after the fix recovers ([Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens)) |
| The second party cannot persist it, or the run stops between the two saves | The first party is ahead. The next run heals it; after an online `alcove invite` or `alcove accept` run, and where a WebRTC inviter's own save failed, both must re-invite ([Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens)) |

Invitation tokens expire after 1 hour by default; a rotated secret's lifetime is governed by [`token_max_age_days`](#authenticationtoken_max_age_days). WebRTC peer addressing is configured in [`connection.role`](#connectionrole), not here.

### `authentication.token_max_age_days`

*Type:* integer (positive, at most 36500 -- about 100 years)  
*Required:* no

An operator-policy field. A rotated secret has no expiration by default, so a dormant partnership could hold a valid one indefinitely. When `token_max_age_days` is set, each successful exchange stamps `expires` = (the moment of rotation) + `token_max_age_days` days into the rotated `.alcove.key`, so the secret expires after that many days without a successful run, however often the exchange is scheduled.

The next `alcove exchange` enforces it when it loads the key file:

- If `expires` is in the past, the CLI aborts before opening any connection, with an error naming the expired time and directing both parties to re-invite.
- If the secret is within `token_max_age_days / 3` days of expiry, the CLI warns before the exchange; the warning is suppressed when that exchange succeeds and stamps a later `expires`.

An `expires` already set, by this policy or by an invitation's lifetime, is enforced even if the field is later unset. Setting or changing `token_max_age_days` affects only secrets stamped by later rotations. The policy, and the effect on a schedule, are in [SECURITY_DESIGN.md](SECURITY_DESIGN.md#shared-secret-rotation-and-inactivity-limit) and [CLI.md](CLI.md#scheduling-the-run).

```yaml
authentication:
  token_max_age_days: 30
```

---

## Signing

Optional. Configures signing of exchange receipts and trust in the partner's signing key; absent in exchanges that do not sign receipts, except as `mode: none` beside the partner's fingerprint that an acceptance recorded. The block holds only non-secret references: the signing **private key is never in the config** but in a separate owner-read-only signing key file (`signing.identity_file`), and `signing.partner_fingerprint` is a public value. The trust model and certificate format are in [SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning) and [SECURITY_DESIGN.md](SECURITY_DESIGN.md#receipt-signing-keys).

### `signing.mode`

*Type:* string (`none` | `certificate`)  
*Required:* yes, when a `signing` block is present

The receipt signing mode:

| Value | Behavior |
| --- | --- |
| `none` | No receipt; only the unsigned self-attested record is produced |
| `certificate` | Both parties sign one receipt, each with its long-lived signing key, so a third party can verify that both agreed to the same terms |

Set it with `alcove config set signing.mode=certificate`, which turns signed receipts on and makes your signing key if you have none ([Turning on signed receipts](CLI.md#turning-on-signed-receipts)). Writing the value in the file by hand makes no key; [`alcove signing fingerprint`](CLI.md#signing-key-fingerprint) makes one.

`certificate` requires a named party ([`linkage_terms.identity`](#linkage_termsidentity)) and is refused before the exchange runs without one. It does not require [`signing.partner_fingerprint`](#signingpartner_fingerprint): a run with none on file pins the certificate the partner presents at the authenticated setup step, and a run with no authenticated setup step to pin on is refused. Under `certificate` mode an authenticated CLI exchange produces a signed receipt: both parties sign the same statement and swap signatures, each verifying the partner's pinned certificate first (see [SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#the-signed-receipt-step)). [`alcove record verify`](CLI.md#verifying-the-signed-receipt) verifies a stored receipt later.

### `signing.identity_file`

*Type:* string (path)  
*Required:* no

Path to this party's signing key file (the P-256 private key, the ML-DSA-87 one where the key signs with both, and its self-signed certificate). Without it, the file is the one in your signing folder, `~/.config/alcove` on your own machine and the folder mounted at `/run/signing` in the container image, or beside the configuration ([Where the signing key lives](CLI.md#where-the-signing-key-lives)). Set it to keep the key somewhere else. In a container, keep it in a mounted folder of its own, separate from the read-write one the rotating key file needs, so this one can be read-only (custody: [SECURITY_DESIGN.md](SECURITY_DESIGN.md#custody-and-persistence); container mounting: [RUNNING_THE_CONTAINER.md](RUNNING_THE_CONTAINER.md#mounting-the-signing-key)):

```yaml
signing:
  mode: certificate
  identity_file: /srv/alcove/signing/alcove-signing-identity.json
```

This is a local path, not an [`@`-file reference](#file-references). A leading `~` (or `~/`) is expanded to the home directory, and a relative path is resolved against the folder holding the configuration; a run whose working directory holds a different file at that path reads the one beside the configuration and warns. Where the file cannot be read or is not there, the error names `signing.identity_file`, the path as written, and the absolute path tried.

Three commands write the file, owner-read-only: [`alcove signing fingerprint`](CLI.md#where-the-signing-key-lives), and, where there is none, [`alcove config set signing.mode=certificate`](CLI.md#turning-on-signed-receipts) and [`alcove accept`](CLI.md#signing-at-acceptance) when you take its offer at a terminal. An exchange and [`alcove record verify`](CLI.md#a-verified-verdict-needs-both-certificates-anchored) only read it, so the directory can be mounted read-only for every run but the creating one and a regeneration. `alcove signing fingerprint --force` regenerates the key and invalidates any fingerprint a partner has pinned ([what a new key costs](CLI.md#regenerating)).

Certificate mode with no signing key at the path, named or default, is refused before the exchange reaches the server (exit 64), with the `alcove signing fingerprint` command that creates it and `mode: none` as the way to run unsigned meanwhile. A path named here that holds no file is never replaced by the default one. `alcove record verify` with no signing key found leaves this party's own certificate unanchored and grades the verdict `INCOMPLETE` (exit 66).

### `signing.partner_fingerprint`

*Type:* string (43-character unpadded base64url SHA-256)  
*Required:* no; written by `alcove accept` from an invitation that states it, or recorded by the first exchange when absent

The partner's pinned certificate fingerprint. A presented partner certificate is trusted only if its self-signature verifies and its fingerprint matches this value; a mismatch rejects the certificate, and any receipt it holds, before this party sends any linkage key or payload. The value stays valid until the partner regenerates its signing key. Three ways to fill it:

- **Accept an invitation that states it.** An invitation your partner made with `alcove invite` from a configuration that signs states their fingerprint, and `alcove accept` writes it here, replacing any value on file ([CLI.md](CLI.md#your-partners-signing-fingerprint)).
- **Set it by hand.** The first exchange then refuses a partner certificate that does not match it.
- **Leave it out**, and the first exchange adopts the certificate presented at the authenticated setup step, writes its fingerprint here, and states the value on stderr and on the machine-readable warning stream.

What each pin is anchored to: [SECURITY_DESIGN.md](SECURITY_DESIGN.md#pinned-self-signed-trust-model). Which commands write this field:

- `alcove accept` writes the value its invitation states.
- `alcove config set signing.partner_fingerprint=VALUE` writes the value you give it.
- `alcove exchange` writes it only into the configuration file named on its command line, and only when the file holds none. A run whose partner presents a different certificate that passes its self-signature and identity checks is refused, states both fingerprints, and leaves the file unchanged; the refusal asks you to check with your partner first, names the `alcove config set` command that trusts the presented one if they changed signing keys, and asks them to sign with the pinned key if they did not. One that fails either check is refused for that check instead, states no fingerprints and no trust step, and leaves the file unchanged.

Before you replace the value, note the old one: a receipt your partner signed with their earlier key verifies only with that key's fingerprint ([CLI.md](CLI.md#receipts-signed-with-an-earlier-key)).

A file `0.9.0-beta.2` wrote may also hold `signing.partner_predecessor` beside this one. Alcove ignores it, and you can delete it.

An offline `alcove invite` from the configuration leaves the field as it is. No schema rule ties this field to `signing.mode`, so a config with no partner fingerprint yet still parses.

```yaml
signing:
  mode: certificate
  partner_fingerprint: iWD-ZB69Oz6gOpaX_OoC7sD8ohIZj2lETC9qbl-IbPg
```

### Where the receipt is written

No setting names the receipt's location. Under `certificate` mode the CLI writes the signed receipt to a timestamped `alcove-receipt-<time>.json` in the run's output folder, or the working directory when the result goes to stdout, with the same stamp as the exchange record ([Where a run's files go](spec/EXCHANGE_RECORD.md#where-a-runs-files-go)). The file is written owner-only. It holds no payload contents and no private keys: only public certificates, signatures, the statement both parties signed, and a copy of the partner's linkage terms. It binds both parties' identities and the agreed terms, so it is not anonymous. What a holder learns: [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md#receipt-privacy-properties).

A receipt is accepted only if the identity the partner used in its agreed terms exactly matches the one its certificate authorizes. A party that uses a different identity string needs a regenerated certificate; see [SIGNED_RECEIPT.md](spec/SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning).

---

## Key store

*Type:* object  
*Required:* no  
*Applies to:* the commands listed at the end of this section, on all channels

Optional. Names where the CLI keeps the shared secret in place of the key file: one secret in a Vault or OpenBao KV version 2 engine. It is for a scheduled job with no writable volume, such as a Kubernetes CronJob ([Keeping the key in Vault](RUNNING_THE_CONTAINER.md#keeping-the-key-in-vault)). Without the block, the key file stays where the shared secret lives.

The secret holds the key file's contents as its one field, `key_file`. A run reads it before it connects and writes each change back to it: the rotated secret, and the markers a key file records ([A key exchange that stopped partway](WHEN_A_RUN_FAILS.md#a-key-exchange-that-stopped-partway)). The key file at `--key-file` is neither read nor written. The block holds no credential: the run signs in with a token file its platform supplies.

```yaml
key_store:
  backend: vault
  address: https://vault.example.org:8200
  path: alcove/agency-b
  auth:
    method: kubernetes
    role: alcove-agency-b
```

On an existing configuration, `alcove config set` writes the block, followed by moving its key file into the secret ([Moving a key file into Vault](CLI.md#moving-a-key-file-into-vault)):

```sh
alcove config set key_store.backend=vault \
  key_store.address=https://vault.example.org:8200 \
  key_store.path=alcove/agency-b \
  key_store.auth.method=kubernetes key_store.auth.role=alcove-agency-b
alcove config move-key
```

For a new exchange, `alcove invite` and `alcove accept` take the Vault flags, one per field (the table's Flag column), and write the block, `backend` and `auth.method` included, and the key, with no key file (the list below).

| Field | Flag | Type | Required | Description |
|-------|------|------|----------|-------------|
| `backend` | | string | yes | `vault`, for a Vault or OpenBao server |
| `address` | `--vault-address` | string | yes | The server, as an `http` or `https` url with a host and an optional port, such as `https://vault.example.org:8200`. A path, a query, or a user name in it is refused. Over `http`, the service account token, the Vault token and the shared secret cross the network unencrypted |
| `mount` | `--vault-mount` | string | no | Where the KV version 2 engine is mounted; `secret` when absent |
| `path` | `--vault-path` | string | yes | The secret's path under that mount, such as `alcove/agency-b`: segments of letters, digits, `_`, `.` and `-` joined by `/`, none of them `.` or `..` |
| `auth.method` | | string | yes | How the run signs in; `kubernetes` is the one method |
| `auth.role` | `--vault-role` | string | yes | The Vault role bound to the pod's service account |
| `auth.mount` | `--vault-auth-mount` | string | no | Where the Kubernetes auth method is mounted; `kubernetes` when absent |
| `auth.service_account_token` | `--vault-service-account-token` | string (`@path`) | no | The service account token's file, as an [`@`-file reference](#file-references); `@/var/run/secrets/kubernetes.io/serviceaccount/token` when absent. A value not starting with `@` is refused |

The sign-in methods:

- **`kubernetes`**: Vault exchanges the token Kubernetes mounts into every pod for a short-lived Vault token, so no long-lived Vault credential has to be stored anywhere the job can read it.

The block is validated strictly, as `authentication` and `signing` are. What a run does with it:

- **A secret holding no version** (never written, or its latest version deleted) stops the run, exit 64, naming the secret. [`alcove exchange --invitation`](CLI.md#provisioning-the-key-file-from-an-invitation) writes its first version instead, and is refused while the secret holds a different key, as it is over a different key in a key file; the refusal names `alcove accept`, which [takes a new invitation into the secret](CLI.md#taking-a-new-invitation-into-a-kept-configuration) in place.
- **Every write is a check-and-set** naming the version the run read before it connected, or the one its own last write made. A secret that changed in between, because another copy of this exchange ran, refuses the write, and so does a secret that no longer holds the run's shared secret. The run reports that as a failed save of the rotated secret, exit 69, with the recovery in [Out-of-sync tokens](WHEN_A_RUN_FAILS.md#out-of-sync-tokens).
- **A sign-in or read the server refuses** stops the run before it connects, exit 64, naming the server, the secret or the role. A server that cannot be reached exits 69. A Vault token that expires during the run is replaced: the run signs in again and repeats the refused request once.
- **Nothing of the shared secret or of either token** reaches a log or an error message. An error message quotes Vault's own error text only where that text repeats nothing the run sent.

Which commands use the block:

- **`alcove exchange`, `alcove terms update`, `alcove terms apply`, `alcove relay check` and `alcove relay enroll`** read the shared secret from the secret and never the key file at `--key-file`, and those that write the key write it to the secret.
- **An online `alcove accept` that keeps a configuration holding the block** writes the secret's first version where the secret holds none: the key its exchange rotates from the invitation's, not the invitation's key itself. Where the secret holds a key, the acceptance [takes the invitation into it](CLI.md#taking-a-new-invitation-into-a-kept-configuration), then runs the exchange from the configuration and the secret. Over a secret holding no key, an acceptance that stops before running, for a column the configuration does not send or a partner that signs where it does not, writes the invitation's secret as the first version, as below.
- **An offline `alcove accept`, or an online one under `--no-run`, that keeps a configuration holding the block** reads the secret. Where it holds a key, the acceptance [takes the invitation into it](CLI.md#taking-a-new-invitation-into-a-kept-configuration), writing the invitation's secret there. Where it holds none, the acceptance writes the invitation's secret as the secret's first version, refused where a key was stored after the acceptance read the secret; an offline acceptance over a `webrtc` configuration, given an input file, then runs the exchange from the two. Neither writes a key file.
- **`alcove doctor key-store`** checks the sign-in, the read, and the write permission, and writes nothing ([Checking the Vault key store](CLI.md#checking-the-vault-key-store)).
- **`alcove invite`, and an `alcove accept` that writes a new configuration, given the Vault flags,** sign in and read the secret before anything is written, and refuse a secret already holding a key, one that cannot be read included (exit 64). They write the block into the new configuration and the key into the secret as its first version, and no key file. A key that fails to save removes the configuration just written. Without the flags, they write a key file.
- **An offline `alcove invite` from an existing configuration holding the block** saves the invitation's key in the secret and writes no key file. A secret already holding a key, one that cannot be read included, is refused (exit 64): to start the exchange over with a new invitation, name a secret that holds no key and that your Vault policy covers, with `alcove config set key_store.path=PATH`, or have the secret's current version deleted in Vault, then run the command again.
- **The Vault flags beside an existing configuration the command keeps**, on `alcove invite` or `alcove accept`, must state that configuration's own block. Flags that differ, or flags beside a configuration with no block, are refused (exit 64) with nothing written: set the block with `alcove config set`.
- **`alcove config set`** writes, changes, and removes the block ([Changing your own settings](CLI.md#changing-your-own-settings)), and **`alcove config move-key`** moves an existing key file into the secret ([Moving a key file into Vault](CLI.md#moving-a-key-file-into-vault)).
- **The console** runs an opened configuration holding the block with no key file beside it, and leaves the secret to the CLI.

---

## Retention and disposition

Optional. A self-facing operator note for the [self-attested exchange record](spec/EXCHANGE_RECORD.md): where this party files its copy of the result and under what retention schedule it is held or disposed of. It is purely local -- written into **this** party's record only, never swapped with the partner, cross-checked, or folded into the agreed-terms hash (unlike [linkage terms](#linkage-terms)) -- so the two parties' notes are independent and need not match. Metadata only: it must contain no protected, linkage-field, or payload value.

### `retention_disposition`

*Type:* string  
*Required:* no  
*Consistency:* none (per-party; not exchanged)

A free-text pointer recorded verbatim in the exchange record, so an auditor can see from the record alone where the result (the association table and any received payload) went and under what retention schedule. When present it must be non-empty; omit the field to record no pointer. The record is unsigned and local, so its own retention and access control are the holder's responsibility.

```yaml
retention_disposition: "Filed in Agency A association DB (links.prod); retained 6 years per records schedule RM-7, then purged."
```

The console sets it on its receipts card. The web application offers it when you save an exchange as a recurring one, and a stored recurring exchange changes it under its settings; each later run of that exchange writes it into its record.

---

## Your own columns in the result

Optional. The result file holds your matched record's identifier, your partner's row index, and the payload columns your partner sent ([PROTOCOL.md](spec/PROTOCOL.md#output)). This key adds columns of your own input beside them, so you do not have to join the result back to your input by hand.

Purely local, like [`retention_disposition`](#retention_disposition): not a linkage term, never sent or cross-checked, and not in the agreed-terms hash. Nothing extra is sent, the disclosure and consent displays are unchanged, and your partner's result file is untouched.

### `include_own_columns`

*Type:* string (`disclosed` or `all`)  
*Required:* no  
*Consistency:* none (per-party; not exchanged)

| Value | Columns written |
|-------|-----------------|
| `disclosed` | The columns you send to your partner: the ones your metadata marks `is_payload: true` with a role other than `ignored` |
| `all` | With a `metadata` block, every column the block declares, matching, payload, and ignored alike, and one the run [found by name](#a-field-no-listed-column-serves), but not a column it leaves [undeclared](#input-metadata). With no `metadata` block, every column of your input file. The `metadata` block a run [saves](CLI.md#the-columns-and-cleaning-a-run-saves) under this value lists every column of that file, so later runs return the same ones; to return a column added to the file after that, add it to the block |

Your identifier column is left out of both, since the result's first column already holds it.

```yaml
include_own_columns: all
```

The values come from the matched record each result row addresses and are written after your partner's payload columns. Under a [deduplicating cardinality](spec/DEDUPLICATING_MATCHES.md#deduplicating-cardinalities-many-to-x-matching) they repeat once per pair, as your identifier does; the row count does not change. A value holding a comma, a double quote, or a newline is escaped like every other result cell.

- A **count-only (`psi-c`)** exchange writes no result file, so the key is refused when the configuration is read (exit 64), naming it. Remove the key, or set the algorithm to `psi`.
- A party whose agreed [`output`](#linkage_termsoutput) gives it **no result** ignores the key silently, since which party receives the result is settled at the terms exchange.

A partner payload column whose name collides with one already written takes a `their_` prefix ([PROTOCOL.md](spec/PROTOCOL.md#output)).

The CLI reads the key, as does the console when it runs a config file. The web application sets it on its "Matching & sharing" step and writes it into every artifact that exchange produces; the control appears only where the exchange gives you a result table. A stored recurring exchange changes it under its settings. Your own columns are not covered by the exchange record's commitments, and verification of a result written with the key is unaffected ([EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md#commitment-scheme)).

---

## The key each match was made on

Optional. Under the `cascade` [linkage strategy](#linkage_termslinkage_strategy) each linkage key runs in turn, in the order listed, so a pair can be accepted on an earlier key or on a later, looser one. This key adds a last column to your result file naming which.

Purely local, like [`include_own_columns`](#include_own_columns): nothing about it is sent or hashed, and your partner's result file is unchanged.

### `include_matching_key`

*Type:* boolean  
*Default:* `false`  
*Required:* no  
*Consistency:* none (per-party; not exchanged)

With `true`, the result file ends with a column headed `matched_on_key` containing, for each pair, the `name` of the linkage key it matched on, as the agreed terms spell it, not the value that matched through `split_on`, `swap`, or `generate_fuzzy_comparisons`. Nothing extra is sent, and your partner's result, the agreed terms, and the exchange record are unchanged.

```yaml
include_matching_key: true
```

For a [key that runs only where a field is missing](#keys-that-run-only-where-a-field-is-missing), the name is followed by whose record had no valid date of birth: `FN + LN + SSN4 (your record has no valid date of birth)` or `FN + LN + SSN4 (partner's record has no valid date of birth)`.

The column is written last, and verification of a result containing it is unaffected. It is always headed `matched_on_key`: a partner payload column or one of your own with that name is the one renamed, and an identifier column already named `matched_on_key` moves it to `own_matched_on_key` ([PROTOCOL.md](spec/PROTOCOL.md#output)).

`true` is refused when the configuration is read (exit 64), naming the key, on:

- a **count-only (`psi-c`)** exchange, which writes no result file;
- a **`single-pass`** exchange, for either party, since the party that sends first receives the resolved matches without the rounds behind them;
- terms whose [`output`](#linkage_termsoutput) gives you **no result**.

`alcove exchange --include-matching-key` turns the column on for one run and `--no-include-matching-key` turns it off; the flag overrides the key. The web application sets it on its "Matching & sharing" step and writes it into the same artifacts as the own-columns choice, showing the control unavailable, with the reason, where the terms refuse it, except that the step leaves both controls out for a count-only exchange. The console reads it from an opened configuration and writes it back on a save.

---

## Columns that may be blank

Optional. A run stops before it connects when a column of your input that it matches on has no value in any row, since every key that reads the column would match nothing. This key names the columns that may be blank all the same, for a file where a missing column of values is expected.

### `allowed_blank_columns`

*Type:* list of strings (column names of your input file)
*Required:* no
*Default:* none, so no column may be blank
*Consistency:* none (per-party; not exchanged)

```yaml
allowed_blank_columns:
  - phone
```

- **What counts as blank.** A column is blank when no row has a value left after your [cleaning steps](#data-standardizing-transformations), so a phone column holding only `N/A`, or a date column in another format than the one configured, is blank too. It is judged for each linkage field the column supplies: a `ssn` column that holds only last-four values gives no full Social Security number, though it supplies the last four digits. A file with no rows does not stop.
- **A column of last four digits.** Where a `ssn` column holds only the last four digits, as `8924`, `***-**-8924` or `000-00-8924`, the run stops, and the message says that is what the column holds rather than that it is empty, and shows none of the digits. Blank cells and cells that hold no number do not change that. One usable full number in the column means the run does not stop. Where the column has no usable full number but some cell holds more than four digits of one, such as a number Alcove rejects or `078-05-XXXX`, the message is the one for a blank column. Listing the column here lets the run go on without the keys that need the full number. To match on the last four digits instead, make the column's type `ssn4` before you agree on the terms.
- **Which columns are looked at.** The columns an element of a linkage key reads. A column only a key's [missing-field condition](#keys-that-run-only-where-a-field-is-missing) reads is not, since the condition is there for its missing value.
- **What it does not see.** The check reads one row at a time. It does not see values left out because too many records share them, or values a key element's own `transform` steps drop.
- **A listed column runs as it did without the check.** Keys that read it find no matches, and the other keys run. Each name is written as your input's header has it. `alcove exchange` warns about a name the input file does not have.
- **What your partner learns.** Alcove does not tell your partner about this setting: it is not a linkage term, and it is not in an invitation, a terms update, or the exchange record. Your partner's software may be able to tell that the column had no values.

`--allow-blank-column` names the columns on a command that has no configuration yet, and is saved here where the command writes one ([A column with no values](CLI.md#a-column-with-no-values)). The console and the web application set it with the checkbox **May be blank**, shown under a blank column where you set up the columns of an exchange. The console writes the choice into `alcove.yaml`, and shows it ticked when you open that file again; for a quick exchange, it shows the checkbox where the run stops, and passes the choice as `--allow-blank-column`. The web application also shows it under **Local settings** on a saved exchange's page, and keeps the choice in the saved exchange, its backup, and its export to the command line.

---

## The field delimiter of your files

Optional. The field delimiter Alcove reads your input CSV by and writes your result file with.

Purely local: nothing about it is sent or hashed, and the two parties need not use the same one.

### `csv_delimiter`

*Type:* string (one character, `tab`, or `detect`)  
*Required:* no  
*Default:* a comma  
*Consistency:* none (per-party; not exchanged)

One character: a tab, or a printable ASCII character other than the double quote (`"`). Anything else - more than one character, an empty value, the double quote, a line break, a character outside ASCII - is refused when the configuration is read, before any credential, terms, or data are sent. Write a tab as `tab` or `\t`, or as a literal tab in a double-quoted YAML string.

`detect` takes the delimiter from the file, among the comma, tab, pipe, semicolon, and the ASCII record and unit separators; a file separated by anything else is read with commas.

```yaml
csv_delimiter: "|"
```

The result file is written with the delimiter this key names, so it can be fed back to the system the input came from; under `detect`, or with the key absent, it is written with commas. A field holding the delimiter, a double quote, or a line break is quoted on the way out. A `--csv-delimiter` flag replaces the key for one run, and `alcove init --csv-delimiter` writes the key into its template; see [CLI.md](CLI.md#the-field-delimiter).

A file read with the wrong delimiter parses as a single column, and the linkage-terms column check refuses it, naming the remedy: set the file's separator, which it names where the header holds a `;` or a `|`, or `detect`.

The CLI reads the key, as does the console when it runs a config file. The web application offers the same choice beside the file picker at each file step, starting on the comma; the choice stays in the browser, no invitation contains it, and a recurring exchange stores it so an unattended run reads the file the same way. Changing it under a stored exchange's settings re-reads the stored input file and states whether it still covers every agreed key before saving. The console offers it at its own file steps and writes it as this key in the configuration it composes; its quick exchange passes it as `--csv-delimiter`.

---

## The file's format version and notes

Optional. Which version of the configuration format the file is written in, and notes about the file that Alcove keeps but never acts on.

### `format_version`

*Type:* integer  
*Required:* no  
*Default:* 1  
*Consistency:* none (describes the file, not the exchange)

The version of the configuration format the file uses. A file Alcove writes states it, including the ones `alcove init`, `alcove invite` and `alcove accept` write; one you write by hand may leave it out. Alcove writes version 2 in a file that has [`connection.sftp_relay`](#connectionsftp_relay) or [`key_store`](#key-store), version 4 in one with a `common_id` type, version 5 in one with [`allowed_blank_columns`](#allowed_blank_columns), and version 1 in any other. You can add any of those to a version-1 file without changing its version. When Alcove updates one setting in your file, it leaves the rest as you wrote it, this field included. An Alcove that reads an older version than the file states refuses the file, naming both versions, so update Alcove to run it. How versions are chosen: [EXCHANGE_FILE.md](spec/EXCHANGE_FILE.md#versioning-and-compatibility-policy).

```yaml
format_version: 1
```

### `about`

*Type:* mapping  
*Required:* no  
*Default:* none  
*Consistency:* none (per-party; not exchanged)

Notes about the file: `minted_at`, `minted_by`, `label`, `comment`, and `form_hint` are the names Alcove uses, and any other name is kept too. No version of Alcove acts on them, and each application keeps the block as it is when it writes the file back.

```yaml
about:
  label: "Quarterly enrollment match"
  comment: "Set up with the county records office."
```

---

## Input metadata

Optional field-level descriptions of the input dataset. If omitted, semantic types are inferred from column names, and the first successful `alcove exchange` saves the columns it inferred here ([The columns and cleaning a run saves](CLI.md#the-columns-and-cleaning-a-run-saves)). A quick exchange with `--save` [lists every column](CLI.md#what-a-quick-exchange-saves). If no column is the record identifier (**Identifiers**, below), output row indices reference positions in the input file.

What a party sends is exactly what its metadata declares:

- A column the metadata does not name is undeclared. Where the block is inferred for a configuration or an invitation, that is every column inference does not recognize (see the table below); a [quick exchange](CLI.md#quick-exchange) declares every column. An undeclared column is never sent and never indexes a record, and is matched on only where a standardization transform names it as its `input` or a run on the command line [finds it by name](#a-field-no-listed-column-serves).
- Before it connects, a run names its undeclared columns: `alcove` logs a notice and, with `--event-stream`, emits a `warning` event with source `undeclaredColumns` ([CLI_EVENTS.md](spec/CLI_EVENTS.md#warning-sources)); the console and the web app show the same notice. To send one, declare it with `is_payload: true` (where the configuration has no `metadata` block, the CLI's notice gives the step that writes one first), or, for an exchange saved in the web app, tick it under **Columns you send** on the exchange's page ([Changing the terms of a saved exchange](MANAGED_EXCHANGE.md#changing-the-terms-of-a-saved-exchange)); to silence the notice, declare it `role: ignored`. To use one as the record identifier (**Identifiers**, below), declare it `role: identifier`. A run that only counts matches (`algorithm: psi-c`) sends no column and shows no notice.
- A column declared as sent (`is_payload: true` with a role other than `ignored`) that the input file does not hold is refused before the run connects, naming the column and, on the command line, the file (`alcove exchange` exits 64). Run again with the file that has the column, or set `is_payload: false`. On the command line, where the file reads as one column and its header shows `;` or `|`, it is refused for the separator instead. Where it reads as one column with neither, the refusal also says its separator may be a different one.

**Column names read from the file:**

- With no `metadata` block, an empty column name, produced by a trailing, leading, or doubled delimiter in the header row, is refused when the file is read, in the CLI and in the web app's file steps. Name the column or remove the empty header field.
- Control and text-direction characters are removed from every header when it is read ([CSV header sanitation](spec/PARSED_INPUT_BOUNDS.md#csv-header-sanitation-at-ingestion)), and the app states which column positions changed. A header made only of them comes back empty and is refused as above, naming the removal as the cause. A `metadata`, `linkage_fields`, or `standardization` name must be written without those characters, as `alcove init` writes it, to name the column.
- A declared name holding those characters is refused by the [name rule](#linkage-terms): the configuration fails to load, naming the field by its issue path (for example `metadata.0.name` from `alcove exchange`) and printing none of the value. A `standardization` `output` or `input` is outside the rule, since neither is sent, but is held to the same 256-character ceiling.
- A transmitted column's name longer than the ceiling is refused during data preparation, before any credential, terms, or data are sent. Shorten the header, or set the column not to transmit (on a [quick exchange](CLI.md#quick-exchange), by writing a configuration with `alcove init URL INPUT_FILE`). A column used only for matching or ignored is not refused over its length, and neither is any column of a party whose partner is entitled to no result. The web app applies the same bound where columns are marked to send, and `alcove invite` refuses an over-long disclosed name (exit 64) before it prints the invitation or writes any file.

`metadata` is a list of column entries directly, not an object wrapping one:

```yaml
metadata:
  - name: "LAST_NAME"
    type: last_name
    role: linkage
    is_payload: false
    description: "Legal last name as recorded at enrollment"
  - name: "DOB"
    type: date_of_birth
    role: linkage
    is_payload: false
  - name: "CLIENT_ID"
    type: identifier
    role: identifier
    is_payload: false
    description: "Internal client identifier"
  - name: "PROGRAM_START_DATE"
    type: other
    role: payload
    is_payload: true
    description: "Date client enrolled in the program"
  - name: "COUNTY"
    type: other
    role: ignored
    is_payload: false
    description: "Present in the input but excluded from this exchange"
```

### Column fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | yes | Column name in the input CSV; must be non-empty, at most 256 characters, unique within the metadata block (matched case-sensitively), and free of control and text-direction characters (the [name rule](#linkage-terms) above). A violation is rejected at config parse |
| `type` | string | yes | Semantic type (see [Semantic Types](#semantic-types) above) |
| `role` | enum | yes | `linkage`, `identifier`, `payload`, or `ignored` |
| `is_payload` | boolean | yes | Whether this column is transmitted as payload data after the intersection is identified |
| `description` | string | no | Your own note on the column. It stays in this party's file: the description your partner sees is the one in [`linkage_terms.payload.send`](#linkage_termspayload) |

**A `metadata` block is all-or-nothing per column.** `type`, `role`, and `is_payload` are required on every column the block lists, and a column missing any of them is rejected when the configuration is read. Beside a block, a run infers a column only for [a field no listed column serves](#a-field-no-listed-column-serves). When the whole `metadata` block is absent, every column is inferred, over the input file's header row:

- **Configuration or invitation.** An `alcove exchange` configuration with no `metadata` block, and an invitation composed from an input file, infer only the columns they recognize and send none of them; every other column is undeclared and not sent.
- **Quick exchange.** A run with no invitation and no configuration, on the command line or in the console, declares every column: each column whose name is neither a recognized linkage name nor an id column is sent, except one that identifies the person, such as `Full Name`, a mother's maiden name, or an ID number, such as `SSID` ([held back names](spec/DEFAULT_STANDARDIZATION.md#held-back-names)), and one with the name of an identifier or a ZIP code behind a `#`, such as `#phone` or `#zip`. A column about a relative, such as `Guardian Phone`, is sent unless Alcove recognizes its name, as it does `Guardian ID` and `Mother DOB`. A linkage column under an unrecognized name, such as `Given`, is also sent. The pre-run display lists each column sent.

| Column | `type` | Configuration or invitation: `role`, `is_payload` | Quick exchange: `role`, `is_payload` |
|--------|--------|------------------------------------|--------------------------------------|
| A recognized linkage name (`ssn`, `dob`, `first_name`, `phone`, `email`, `zip`, and their aliases, among them each SSN, phone, street number, and unit name with the endings `number`, `no`, `num`, and `nbr`, such as `ssn_number`, `HomePhoneNumber`, and `StreetNo`), or an SSN name behind a `#`, such as `#ssn`, looked up before the id rules below | the matching semantic type | `linkage`, `false` | `linkage`, `false` |
| `id`, `identifier`, a name ending in `_id`, such as `case_id` or `Member ID`, a listed id name, such as `MRN`, `ClientID`, `CaseID`, `StudentID`, or `PersonalID`, or a record number: any other name ending in `number` or `_no`, such as `case_number`, `Record No`, or `CaseNumber`, or in `No` after a lowercase letter, such as `RecordNo`, or a listed run-together name such as `RECORDNO`, other than a name ending in `yes_no` or `yesno` | `identifier` | `identifier`, `false` when it is the record identifier (below); otherwise undeclared and not sent | `identifier` when it is the record identifier (below), otherwise `ignored`; `false` |
| A name the table does not list | `other` | undeclared: no entry, not sent | `payload`, `true`, except a [held back name](spec/DEFAULT_STANDARDIZATION.md#held-back-names), such as `Full Name` or `Home Address`, and the name of an identifier or a ZIP code behind a `#`, such as `#phone` or `#zip`, which are not sent |

The complete list of names that infer each type, with each one's role and payload default, is in [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#type-inference-from-column-names); no other name is recognized. A header is compared ignoring letter case and any character that is not a letter or digit at either end, with each run of whitespace, `_`, `-`, and `.` inside it read as one `_` and each `#` read as `number`, then matched whole; a `#` before an SSN name or a listed id name, as in `#ssn` or `#CaseID`, is left out. A quick exchange also holds back a column with the name of another identifier or a ZIP code behind a `#`, such as `#phone` or `#zip`, and one with a [held back name](spec/DEFAULT_STANDARDIZATION.md#held-back-names), such as `Full Name`, `Maiden Name`, `Home Address`, `Mother's Maiden Name`, or `Passport`, without matching on it. So `ZIP`, `First Name`, ` ssn`, `(ssn)`, `Tel.`, `SSN #`, `Surname`, `Patient Last Name`, and `Birth Date` are recognized, while `Given`, `zip_area`, and `ssn_status` are not. `First`, `Last`, and `Birthday` are the first name, last name, and date of birth only where the file has no fuller column for it, such as `Given Name` or `DOB`; beside one, they are not matched on or sent, nor is `#ssn` beside `ssn`. The column keeps its header as written in the display, the bindings, and the result.

**Identifiers.** The first `identifier`-typed column in the header gets `role: identifier`: in a header of `case_id` then `Record ID`, or `case_id` then `id`, `case_id` indexes the records. A record number, which is often not unique to one record, is passed over when an `identifier`-typed column that is not a record number follows it: in a header of `Visit Number` then `client_id`, `client_id` indexes the records, and with only record numbers, the first indexes them. Every other `identifier`-typed column is undeclared, or declared `role: ignored` on a quick exchange. An ID column about a relative counts as any other does: in a header of `Guardian ID` then `case_id`, `Guardian ID` indexes the records. To index by a different column, declare it with `role: identifier` in a `metadata` block. Inference sends no `identifier`-typed column, whatever its name. To send your record identifier for matched records, set `is_payload: true` on its entry in a `metadata` block, or choose **record identifier - sent to your partner** in the web app's or console's column settings. A quick exchange sends none; to send one, write a configuration with [`alcove init`](CLI.md#initialization) and run `alcove exchange`.

**A common ID as the record identifier.** When a file's only ID column is a `common_id`, such as one `Medicaid ID` column with no `client_id` and no record number, and no linkage key matches on it, that column indexes the records and heads the result under its own name. It is sent only if you mark it sent. Its `metadata` entry can stay `role: linkage`, as Alcove writes it, so that terms that later match on it still can. A quick exchange with `--save` [writes `role: identifier`](CLI.md#what-a-quick-exchange-saves) instead. With two `common_id` columns and no other ID column, the result numbers the rows instead; declare one of them `role: identifier` to index by it.

**`role` and `is_payload`.** A column used for linkage or as an identifier can also have `is_payload: true`: it is matched on *and* delivered to the partner for matched rows. In the web app's and console's column settings, **used to match - sent to your partner** is `role: linkage` with `is_payload: true`, and **record identifier - sent to your partner** is `role: identifier` with `is_payload: true`. Any other column is sent only when declared `role: payload` with `is_payload: true`, as a quick exchange declares it.

**`role: ignored`** declares a column used for nothing: never matched, never an identifier, never sent, even with `is_payload: true`, which draws [a warning](spec/EXCHANGE_FILE.md#settings-a-run-does-not-use). To send such a column, set `role: payload` as well. Unlike an undeclared column, a transform naming it binds nothing, and it is dropped from the run's notice. Inference assigns `ignored` only on a quick exchange: to an `identifier`-typed column that is not the record identifier, to a short name column beside a fuller one or `#ssn` beside `ssn`, to a column with a held back name, such as `Full Name` or `Home Address`, and to one with the name of another identifier or a ZIP code behind a `#`, such as `#phone` or `#zip`. The configuration `--save` writes lists these with `role: payload` and `is_payload: false` instead, so that `is_payload: true` alone sends one. The column settings list an undeclared column as ignored so it can be chosen.

**What is matched on.** A column's standardized value enters a linkage key when it is roled `linkage` and its `type` matches a linkage field, or when a [data standardizing transformation](#data-standardizing-transformations) names it as `input` for that field. An undeclared column named by a transform is matched on as the transform states; a declared column so named binds only when it is roled `linkage`. A column roled `identifier`, `payload`, or `ignored` is never matched on. A linkage field with no column bound to it is reported as unsatisfiable before the exchange runs.

### A field no listed column serves

When you accept terms with a new linkage field, your `metadata` block may list no column for it. A run on the command line, including one the console starts, then looks for the field's column in the input file by name, as a run with no `metadata` block does, and matches on it:

- It looks only among the columns the block does not list. A column the block lists keeps the use the block gives it, so one listed as `ignored` or `payload` is not matched on.
- The column it finds is matched on and never sent, and gets the default cleaning of its type, whether or not the configuration has a `standardization` block. The display before the run names it on the `matched on` line. Where the run matches nobody, its last lines name the field and the column again, so that you can see whether it is the one you mean.
- A successful run adds the column and its cleaning to the configuration where the next run then reads the same file the same way ([The columns and cleaning a run saves](CLI.md#the-columns-and-cleaning-a-run-saves)), and later runs read that column. Otherwise each run looks again and writes the lines for you to add, except where saving stopped because the configuration had changed since the run read it. To settle the choice yourself, list the column in the `metadata` block with `role: linkage` and, where the configuration has a `standardization` block, add the field's entry there. Where `linkage_terms.payload.send` names the column, the run writes both entries for you to add ([CLI.md](CLI.md#a-column-your-terms-send-and-your-configuration-does-not)).

For a field a key matches on, the run stops before it connects (exit 64), naming the field and what to change, where the file has no such column, where the block lists the column for another use, or where two `common_id` columns could each be the field's. It also stops where the file lacks a column the block lists for a field, or the one a transformation names: it does not take another in its place.

A date of birth that only a key's [`condition`](#keys-that-run-only-where-a-field-is-missing) reads is looked for the same way. Where no column is found for it, or the block lists the column for another use, the run does not stop: every record counts as having no valid date of birth.

The web app does not look for a column this way: when a partner changes the terms of a saved exchange, you choose the column on its page ([Changing the terms of a saved exchange](MANAGED_EXCHANGE.md#changing-the-terms-of-a-saved-exchange)).

---

## Data standardizing transformations

Optional per-column transformations applied before linkage keys are built. Where the configuration has no `standardization` block, a run cleans each column by the default of its type, and a successful `alcove exchange`, or a quick exchange with `--save`, saves that cleaning here ([The columns and cleaning a run saves](CLI.md#the-columns-and-cleaning-a-run-saves)). A block the configuration has can gain an entry for a column a run [found by name](#a-field-no-listed-column-serves). Each transformation reads one input column, applies a sequence of steps, and writes the result under a linkage field name: its `output` must match the `name` of a field in `linkage_terms.linkage_fields`.

```yaml
standardization:
  - output: last_name      # matches linkage_terms.linkage_fields[].name
    input: LAST_NAME
    steps:
      - function: remove_affixes
      - function: remove_punctuation
      - function: to_upper_case

  - output: date_of_birth
    input: DOB
    steps:
      - function: parse_date
        params:
          input_format: "MM/DD/YYYY"
          output_format: "YYYYMMDD"

  - output: ssn
    input: SSN_RAW
    steps:
      - function: remove_dashes
      - function: null_if
        params:
          values: ["000000000", "123456789", "111111111"]

  - output: last_name_variants   # fan-out: one row -> multiple PSI entries (see Fan-out below)
    input: LAST_NAME
    steps:
      - function: to_upper_case
      - function: split_on
        params:
          delimiter: "[-\\s]"
          include_original: true  # keep "SMITH-JONES" as well as "SMITH", "JONES"
```

Each linkage field may have at most one transformation. A field with none is given an identity transformation and bound to an input column by matching the field's semantic type against the column's metadata, so its values are matched on uncleaned. The exception is a field whose column the run [found by name](#a-field-no-listed-column-serves), which gets the default cleaning of its type. A configuration that authors no `standardization` at all is cleaned by the per-type defaults, a cross-party contract specified in [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md).

An authored `standardization` that contradicts the linkage terms - an `output` naming no declared linkage field, or a step naming an unknown `function` - fails closed (the CLI exits 64), naming the output or function. `alcove exchange`, and any run that creates no invitation, refuses during data preparation, before any credential, terms, or data are sent; on a quick exchange the first-use host-key probe of an unpinned SFTP server, which presents no credential, can precede it ([SFTP_CONNECTION.md](spec/SFTP_CONNECTION.md#sftp-host-key-verification)). A config-source `alcove invite` refuses before it creates the invitation.

Under the count-only algorithm a `split_on` step in a party's own `standardization` is refused when that party prepares its data; a `split_on` in a linkage key element's `transform` runs. See [Fan-out (multi-value fields)](#fan-out-multi-value-fields).

### Transformation fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `output` | string | yes | Name of a linkage field from `linkage_terms.linkage_fields` |
| `input` | string | yes | Column name in the raw input CSV |
| `steps` | array | no | Steps applied in order; if omitted or empty the raw value is used unchanged, and a run marks the field `as typed, no cleaning` |
| `max_people_per_value` | integer | no | The most distinct people in your own file who may hold one cleaned value of this field; a value held by more is dropped from every record holding it. If omitted, no value is dropped for being shared |
| `null_if_last_name` | object | no | `values` and `last_names`, two lists of cleaned values: this field's value is dropped from a record when it is one of `values` and the record's cleaned last name is one of `last_names`. If omitted, no value is dropped for its last name |

`max_people_per_value` screens the whole file after the steps have cleaned each record, before keys are built, dropping a value one person could not hold alone, such as one SSN recorded for two people or an organization's phone number recorded for many clients. A person is a record's cleaned first name and date of birth, read from your own columns of those types whether or not the terms use them, so a person's own duplicate records count once. When your own terms set `deduplicate`, a record whose SSN is dropped also loses the `ssn4` value read from the same column. The default cleaning sets it on `ssn`, `phone_number`, and `email_address` fields ([Shared-value screens](spec/DEFAULT_STANDARDIZATION.md#shared-value-screens)).

`null_if_last_name` reads the last name from your own last-name column, cleaned by your `last_name` transformation or the default one, whether or not the terms use it. The default cleaning sets it on a `first_name` field to drop the first name `JOHN` or `JANE` beside the last name `DOE`, so such a record matches only on keys without a first name ([First name beside a listed last name](spec/DEFAULT_STANDARDIZATION.md#first-name-beside-a-listed-last-name)).

Neither setting is sent to your partner, and you may change or remove either default in your own standardization. In the web app and the console, each field's card on the Cleaning tab edits both; an entry cleaning would change, and so never match, is flagged with the form to enter instead, and a limit that is not a whole number of 1 or more blocks the invitation or the exchange.

### Step fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `function` | string | yes | Name of the function to apply (see Available functions below) |
| `params` | object | no | Function-specific parameters |

A step declares at most 16 parameters. The invitation's consent summary states each one in the snake_case spelling the document schema uses (`include_original`; a free-form key `keyMaterial` shows as `key_material`), and a refusal names it the same way. Refused where a document is read, from a partner's invitation or your own configuration alike: a private key block in a parameter value, a parameter name, a step's function name, or the `identity`; and a `null_if` step declaring both `value` and `values`. See [TRANSFORM_PARAMETER_BOUNDS.md](spec/TRANSFORM_PARAMETER_BOUNDS.md#transform-parameter-declared-types).

### Unicode normalization

Before the first step of any transformation runs, the input value is normalized to Unicode NFC, for every field, including one with no `steps`. Two parties holding the same value in different normalization forms (precomposed on one side, decomposed on the other) therefore match. NFC, not NFKC, is used: ligatures and full-width forms are preserved.

Literal values a step injects into or compares against the data - `null_if` values, a `coalesce` default, a `replace_regex` replacement, and a `pad_left` character - are normalized to NFC too, and the assembled key string is normalized again after its elements are concatenated. Regex *patterns* (`replace_regex`, `extract_regex`, `filter_regex`, `split_on`) are applied as written; write any non-ASCII in a pattern in NFC.

`to_upper_case` can emit a non-NFC sequence for six code points (on `U+0390` it gives `U+0399 U+0308 U+0301`), so `null_if`, `filter_regex`, `extract_regex`, `replace_regex`, `split_on`, and `parse_date` normalize the value they inspect to NFC before matching. `null_if` and `filter_regex` pass the original value on unchanged; the steps that derive a new value derive it from the normalized form.

### Null propagation

A step may produce `null` to signal that the record has no valid value for this field. Once a step produces `null`, all subsequent steps are skipped and the field is absent from the record's PSI entry for any linkage key that references it. This is the intended mechanism for enforcing `exclude` constraints declared in a linkage field: a `null_if` step actively removes excluded values rather than merely warning.

`coalesce` is the only function that acts on `null`: it substitutes a literal default, allowing a pipeline to recover from an earlier null-producing step.

### Fan-out (multi-value fields)

The `split_on` function produces `set<string>` instead of a single `string`, so the field holds several candidate values. Each value is a separate PSI entry for the row, and every entry keeps the row's identifier, so a match resolves back to the source row.

**Cross-product**: a linkage key over several fan-out fields matches on the cartesian product of their values; a `split_on` on both `first_name` and `last_name` with two parts each produces four key strings per row. The count is capped at the width the agreed terms declare for that key: 20 candidate values for each element that splits, multiplied together. A row over the cap sits that key's round out, as a row with no value does, remains eligible for later keys, and draws an informational line; a round names the first few dropped rows and then one line with that key's totals. The cap and its arithmetic: [FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#fan-out-matching-multi-value-key-candidates).

**Either linkage strategy**: fan-out runs under [`cascade`](#linkage_termslinkage_strategy) and `single-pass` with the same table on the same rows; each strategy keeps its own disclosure. A key whose element splits costs 20 toward the single-pass dataset ceiling in place of 1; a fan-out in your own `standardization` multiplies the record count you declare instead ([FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#the-width-bound-a-per-key-candidate-cap-the-terms-declare)). The count-only algorithm [`psi-c`](#linkage_termsalgorithm) counts a key element's fan-out, every record sending the key's declared width in encrypted values on both sides, and refuses a fan-out in a party's own `standardization` when that party prepares its data and again when the exchange starts. `deduplicate: true` on both parties does not ([`linkage_terms.deduplicate`](#linkage_termsdeduplicate)).

**What the accepting party is told**: an invitation whose linkage keys split a value marks each such key element as matching on several values and states the consequences: matching per candidate, the record leaving later keys once any candidate matches, and the candidate grouping the resolver is handed. A fan-out in your own `standardization` is local and in no invitation.

**Authoring in the web app and the console**: the cleaning-step menu offers `split_on`, in the invite editor and on the accepting party's Cleaning tab, and the linkage-key editor offers it on a key element. Under a count-only invitation the accepting party's menu does not offer it, and a splitting step in its own cleaning blocks the start. A configuration pasted into the import box, or opened in the console, loads its `standardization` as `alcove exchange` reads it; each field whose cleaning could not be loaded is named with the reason.

**Match resolution**: when several entries from one row match in a key's round, the parties do not communicate to resolve it. Both derive the same record pairing locally: a deterministic rule accepts at most one pair per record, and every record whose candidates matched at all leaves the candidate set for later keys, so a record matches once or not at all ([FAN_OUT_MATCHING.md](spec/FAN_OUT_MATCHING.md#fan-out-matching-multi-value-key-candidates)). That is the pairing when neither party sets `deduplicate: true`; where one does, see [Fan-out with `deduplicate`](#fan-out-with-deduplicate).

**Distinction from `generate_fuzzy_comparisons`**: a standardization fan-out says a field has several legitimate canonical values (a hyphenated name and its parts), and several matches from one row may all be meaningful. `generate_fuzzy_comparisons` generates approximate variants of one value to tolerate entry errors, and one match is expected.

#### Fan-out with `deduplicate`

A template whose keys split a value (or expand it with `generate_fuzzy_comparisons`) and whose terms declare [`deduplicate: true`](#linkage_termsdeduplicate) is run as written, under either linkage strategy and every cardinality, so each axis keeps its own rule and the two compose. The composition is in [DEDUPLICATING_MATCHES.md](spec/DEDUPLICATING_MATCHES.md#the-per-side-rules); what it yields:

- **One-sided (`true` / `false`):** each of the declaring party's records is paired at most once per key. A record of the other party may be paired with several of them, including records that matched it on different values of its own candidate set. Any record in a candidate pair leaves later keys, paired or not.
- **Both sides (`true` / `true`):** every candidate pair a key produces is accepted. A record matching on several values joins every group those values reach, so a result group can hold two records of one party that share no value, joined only through the several values of one partner record ([the entity closure](spec/DEDUPLICATING_MATCHES.md#the-many-to-many-entity-closure)). The result file holds one row per matched pair, and the run's report states the cluster sizes.

To author one:

- Set `deduplicate: true` on a party only where its own file can hold the same individual more than once, and give that party `expects_output: true`. A count-only (`psi-c`) template must declare `deduplicate: false`.
- Keep the number of values a record can produce on a key small (a splitting element is capped at 20 values). One record with many values can pull a large share of a round into one group, and the protocol sets no ceiling on that.
- Put a more precise key earlier: the key a group forms on is the most precise one any member matched under, and a later key cannot widen it.
- Read the cluster report after a first run on a sample. A group holding a large share of either file marks a key that named a household or a shared part of a value rather than a person, and the group's count of distinct values separates a value the records share from one record's several values joining groups.

The invitation's consent display states both halves: the several-values note on each such key, and, where the two parties' `deduplicate` values can both be `true`, that records sharing no matched value are disclosed to both parties as one group. [The built-in rules](#the-built-in-rules) declare both, so a built-in template shows the second sentence wherever the pair can be both-sided.

### Available functions

Parameter names are written in snake_case in YAML (`input_format`, `include_original`). Unlike `connection.provider_options`, a `params` block is not passed verbatim.

**Each parameter has a type, and a wrong one is refused when the document is read**, in a configuration file and in an invitation alike, naming the parameter and the type it got. A string parameter must be quoted where YAML would read it as something else: an unquoted `0`, `007`, `true`, or `null` is a number, a boolean, or a null. `substring`'s `start` and `length` and `pad_left`'s `length` are whole numbers, and `split_on`'s `include_original` is `true` or `false`. Leave a parameter out to take its default; a `null` is not a default. `pattern` (`replace_regex`, `extract_regex`, `filter_regex`) and `delimiter` (`split_on`) have no default, and a step missing one is refused when the document is read; a missing `start`, `length`, or `pad_left` `length` is caught at acceptance and again at the run.

**Regex patterns run under a linear-time engine** (RE2 semantics), not the JavaScript engine, so no pattern a partner authors can backtrack catastrophically. The cost is still bounded:

- For `filter_regex` and `extract_regex` the cost per row grows with the value length times the pattern size, so pattern size is capped; a pattern over the limit is rejected at terms validation, naming the step. Long counted repeats such as `.{0,999}` and many capture groups are what reach it; `(?:...)` for a group the step does not read lowers the size.
- For `replace_regex` and `split_on` the cost can grow with the square of the value length; avoid a pattern whose preferred alternative can run to the end of the value (such as `(?:[^#]*#|.)`) on long values.
- In a linkage key's element transform, every regex step (`parse_date` included) counts against the work one row may spend deriving a key. A row that runs past it refuses the exchange, naming the step, or, in a key that `split_on` expands, is left out of that key's round with a warning ([TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md#transform-regex-linear-time-dialect)).
- Backreferences and lookarounds are not supported, and a few escapes and class semantics differ from JavaScript; a pattern outside the dialect is rejected at terms validation. Nested quantifiers such as `(a+)+` are accepted.

The syntax, the size limit, and the JavaScript differences are specified in [TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect).

#### String transformation

| Function | Description | Parameters |
|----------|-------------|------------|
| `remove_non_ascii` | Remove all characters outside of the ASCII set, including emoji and symbols | - |
| `remove_punctuation` | Remove ASCII punctuation and symbols | - |
| `remove_dashes` | Remove hyphens | - |
| `replace_separators_with_spaces` | Replace hyphens, apostrophes, ampersands, slashes, and underscores with spaces, including the typographic apostrophes and dashes in the [punctuation map](spec/DEFAULT_STANDARDIZATION.md#punctuation-map) | - |
| `squash_spaces` | Replace every run of Unicode whitespace (tab, line break, non-breaking space, and the other Unicode spaces) with a single space | - |
| `trim_whitespace` | Remove leading and trailing whitespace | - |
| `to_upper_case` | Convert to uppercase | - |
| `to_lower_case` | Convert to lowercase | - |
| `remove_accents` | Remove accents and other diacritics, ASCII-ifying the text, and spell out the Latin letters that have no accent to strip (the [letter table](spec/DEFAULT_STANDARDIZATION.md#letter-table)); re-normalizes to NFC after the diacritic strip | - |
| `remove_affixes` | Remove name titles (Mr., Dr., ...) that lead the value and suffixes (Jr., III, ...) that end it, each only while another word remains; a title or suffix word elsewhere is kept, and runs of whitespace collapse to one space. The word lists: [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#affix-removal) | - |
| `substring` | Extract a substring | `start` (integer, 1-indexed, required; negative counts from end), `length` (positive integer, required) |
| `parse_date` | Reformat a date string | `input_format` (default `MM/DD/YYYY`), `output_format` (default `YYYYMMDD`), each at most 256 characters; an empty `output_format` is refused, since it would render every date to the empty string; tokens: `YYYY`, `YY`, `MM`, `DD` |
| `pad_left` | Left-pad the value with a fill character up to a target length; pass-through if already at or above the length | `length` (positive integer, required; capped at 256 in a linkage key element's `transform`, uncapped in a `standardization` step), `char` (single character, default `"0"`) |
| `phonetic` | Apply a phonetic encoding | `algorithm`: `soundex` (default); result is a 4-character string, or `null` for a value carrying no letters |
| `zip3` | Keep the first three digits of a five-digit ZIP code, leading zeros included (`02139` -> `021`); produce `null` for any value that is not exactly five digits | - |
| `state_code` | Replace a US state, District of Columbia, or territory name, in any letter case, with its two-letter USPS code, keeping a code as it is; produce `null` for any other value. The recognized names: [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#state-and-territory-codes) | - |
| `usps_street_name` | Write a street name's suffix and directionals in their USPS Publication 28 forms, read by position: a trailing directional, the suffix before it, and a leading directional are abbreviated (`NORTH BAY STREET` -> `N BAY ST`), and a directional or suffix word that is part of the name is spelled out. Other words are kept as written; words are compared in any letter case, and runs of whitespace collapse to one space. The rules and tables: [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#street-name-abbreviations) | - |
| `gmail_address` | For an address at `gmail.com` or `googlemail.com`, in any letter case, remove every dot before the `@` and a `+` with everything after it up to the `@`, and write the domain as `gmail.com` (`Jane.Doe+clinic@googlemail.com` -> `JaneDoe@gmail.com`), following Google's normalization; keep any other value, including an address at another domain or one with more than one `@`, as it is. The rule: [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md#email_address) | - |
| `replace_regex` | Replace all regex matches | `pattern` (required), `replacement` (default `""`) |
| `extract_regex` | Keep the first capture group, or the whole match if the pattern has none; produce `null` if there is no match or the result is empty | `pattern` (required) |

`parse_date` reads the year from `YYYY` or `YY`. A `YY` value resolves against a fixed cutoff both parties share, so both derive the same year, which may be a year not yet reached. In an `output_format`, `YY` is emitted literally; only `YYYY`, `MM`, and `DD` are substituted. The cutoff: [TRANSFORM_REGEX_DIALECT.md](spec/TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect).

**Steps that can never produce a value are refused before the run.** An exchange is refused unless every agreed linkage key can match, so one dead key stops the run; the CLI reports it before any connection or credential, the web acceptor's confirm-columns step flags the key, and the browser editor badges the key and holds Generate shut. Agree on terms over keys both files can supply. Dead steps:

- a `parse_date` whose `input_format` cannot supply a complete date, such as `MM/DD`;
- a `substring` with `start` or `length` left out, a `start` of `0`, or a `length` of `0`;
- a `substring` with a negative `length` whose window can never open: `start` plus `length` of `1` or more, or a `start` of `-1`.

A window that only overshoots the values a particular file holds is left to the coverage warnings.

**A step that cannot be built is refused when the invitation is created**: a `pad_left` with no `length` or a fill longer than one character, a `phonetic` naming an algorithm this build does not implement, or an unrecognized `function`. A config-source `alcove invite` and the browser editor's Generate both check, naming the step's function where it is recognized and the remedy: correct the step's parameters, or remove it. The browser editor marks a malformed cleaning-step parameter on its input and an unrecognized function on the step, and holds Generate shut until it is fixed; on a linkage-key element only an unrecognized function holds Generate. A document with more transform steps than the limit, counted across all cleaning steps and key element transforms, is refused at the same points with the count and the limit.

**A cleaning step in `standardization` is held to more when the CLI reads the configuration**, before it connects ([Settings no run can use](spec/EXCHANGE_FILE.md#settings-no-run-can-use)): a `params` key its function does not take, an `output` naming no linkage field, a `parse_date` format that matches no date (`yyyy-mm-dd`, `YYY-MM-DDD`) or writes no part of one, and a `substring` that can never produce a value (the shapes listed above) are refused, as is a step that cannot be built. A step inside `linkage_terms` is not: both parties agreed on it.

#### Null-producing (filter) functions

| Function | Description | Parameters |
|----------|-------------|------------|
| `null_if` | Produce `null` if the value matches | `value` (single string) or `values` (array of strings), one or the other |
| `filter_regex` | Produce `null` if the value does not match the pattern | `pattern` (required) |

#### Recovery

| Function | Description | Parameters |
|----------|-------------|------------|
| `coalesce` | Replace `null` (or an empty list after filtering) with a literal default | `default` (string) |

#### Fan-out

See [Fan-out (multi-value fields)](#fan-out-multi-value-fields) for how the values are matched and when a fan-out is refused.

| Function | Description | Parameters |
|----------|-------------|------------|
| `split_on` | Split the value on a regex delimiter, producing `Set<string>` | `delimiter` (regex pattern, required), `include_original` (boolean, default `false`) |

When `split_on` finds no delimiter it returns the value as a single-element set; with `include_original: true` the unsplit value is prepended to the parts. Either way the value is the NFC-normalized form ([Unicode normalization](#unicode-normalization)).

A `delimiter` that can match the empty string - the empty delimiter, or a pattern such as `-*`, `-?`, or `|` - is refused when the document is read, naming the step. Write a delimiter whose every match is at least one character, such as `-+`. The web app's step editor marks such a delimiter as you type it.

Steps following `split_on` are applied element-wise across all parts. Null-producing steps filter individual elements; if all elements are filtered the field becomes `null` and `coalesce` may recover it.

---

## Where each setting is edited

What each application does with each setting when it opens a configuration. On the command line the editor is `alcove.yaml` itself, which `alcove init` writes with every optional section present as a commented example, so a command-line cell states only whether a command, flag, or prompt also sets the value. The console and the web application edit what they can run, keep the rest unchanged, and refuse a setting they cannot run or cannot write back unchanged; the reasons are under the table.

The columns:

- **Command line** -- whether an `alcove` command, flag, or prompt sets the value. Anything the command line does not set, you set by editing `alcove.yaml`.
- **Console** -- what opening an `alcove.yaml` from the working folder does with the value, and whether a console control changes it afterwards.
- **Web application** -- what importing an `alcove.yaml` as a stored exchange does with the value, and whether that exchange's settings change it afterwards.

The cells:

- **authored** -- you can set the value here: a command, flag, prompt, or control writes it, or the application works it out from your input file ("inferred") or records it when you invite or accept. Terms copied unchanged from a partner's invitation do not count.
- **carried** -- the application keeps the value you wrote and writes it back unchanged, and uses it where it applies, but has no control for it and does not tell you so. Change it by editing the file or in another application.
- **carried with a notice** -- carried, and the application tells you which settings it holds unchanged.
- **refused** -- the application will not open the configuration, or will not run it, while it states the setting, and names the setting.
- **dropped** -- the application opens the configuration but uses its own value in place of the one you wrote, or leaves it out, without telling you. This is a defect, not a design.
- **not applicable** -- the application supplies the value itself, the setting has no effect there, or the setting belongs to a channel the application does not run (see `connection.channel`).

| Setting | Command line | Console | Web application |
|---------|--------------|---------|-----------------|
| **[Linkage terms](#linkage-terms)** | | | |
| `linkage_terms.version` | not applicable | not applicable | carried with a notice |
| `linkage_terms.identity` | authored | authored | carried with a notice |
| `linkage_terms.date` | not applicable | not applicable | carried with a notice |
| `linkage_terms.algorithm` | carried | authored | carried with a notice |
| `linkage_terms.linkage_strategy` | authored | authored | carried with a notice |
| `linkage_terms.output.expects_output` | carried | authored | carried with a notice |
| `linkage_terms.output.share_with_partner` | carried | authored | carried with a notice |
| `linkage_terms.deduplicate` | authored (quick exchange and `alcove accept`) | authored | carried with a notice |
| `expected_partner_deduplicate` | authored (recorded on accept) | carried with a notice | carried with a notice |
| `linkage_terms.linkage_fields` (`name`, `type`) | authored (inferred) | authored (inferred) | carried with a notice |
| `linkage_terms.linkage_fields` (`constraints`) | carried | carried with a notice | carried with a notice |
| `linkage_terms.linkage_keys` | authored (inferred) | authored | carried with a notice |
| `linkage_terms.legal_agreement` | carried | authored | carried with a notice |
| `linkage_terms.payload.send` (`name`) | authored (stated from `metadata` on invite and update) | authored (inferred) | carried with a notice |
| `linkage_terms.payload.send` (`description`) | carried | carried with a notice | carried with a notice |
| `linkage_terms.payload.receive` | authored (recorded on accept, on save, or on the first run) | carried with a notice (left out once you choose not to receive the results) | carried with a notice |
| **[Connection](#connection)** | | | |
| `connection.channel` | authored | authored; an opened file runs in place on its own channel | carried (`webrtc`, and `sftp` imported with its key file); `filedrop`, and `sftp` imported alone, open but are refused at run |
| `connection.path` (filedrop) | authored | authored (under Other settings; the run uses the folder as written, which the console's container reaches only where it is mounted at that path) | not applicable |
| `connection.inbound_path`, `connection.outbound_path` (filedrop) | authored | authored (under Other settings; the run uses the folders as written, which the console's container reaches only where each is mounted at that path) | not applicable |
| `connection.server.host` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.port` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.path` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.inbound_path` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.outbound_path` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.username` (sftp) | authored | authored (under **Edit connection** on the review step) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.server.password` | authored | authored (under **Edit connection** on the review step, as its file's path; the value is never shown, and a warning names a file inside the working folder) | carried (as an `@path` only; runs here sign in with the private key file or password you give on the exchange's page) |
| `connection.server.private_key` | authored | authored (under **Edit connection** on the review step, as its file's path; the value is never shown, and a warning names a file inside the working folder) | carried (as an `@path` only; runs here sign in with the private key file or password you give on the exchange's page) |
| `connection.server.private_key_passphrase` | authored | authored (under **Edit connection** on the review step, as its file's path; the value is never shown, and a warning names a file inside the working folder) | carried (as an `@path` only; runs here sign in with the private key file or password you give on the exchange's page) |
| `connection.server.keyboard_interactive` | authored | authored (under **Edit connection** on the review step) | carried |
| `connection.server.host_key_fingerprint` | authored | authored (under **Edit connection** on the review step) | carried |
| `connection.server.certificate` | refused | refused | refused |
| `connection.server.known_hosts` | refused | refused | refused |
| `connection.server.provision` (sftp) | authored (`alcove config set`) | authored (under Other settings) | carried |
| `connection.server.provision` (webrtc) | authored (`alcove config set`) | authored (under Other settings) | refused |
| `connection.server.host`, `port`, `path` (webrtc) | authored | authored (under Other settings) | carried |
| `connection.server.secure` (webrtc) | authored | authored (under Other settings) | refused |
| `connection.server.key` (webrtc) | carried | carried with a notice | refused |
| `connection.server.username` (webrtc) | not applicable | not applicable | refused |
| `connection.sftp_relay` (sftp) | authored (an online `alcove invite --sftp-relay` saves it, and `alcove accept` saves an SFTP invitation's) | authored (under Other settings) | authored (an import with the key file asks for the relay, filled in from this value, and Connection settings on a saved exchange's page changes it) |
| `connection.role` | authored | authored (under Other settings) | carried |
| `connection.stun` | authored (`alcove config set`) | authored (under Other settings) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.turn` | carried | authored (each `url` alone, under the coordination server; an entry with an account is carried, and can be removed) | authored (each `url` alone, or a provider's key id, under Connection settings on a saved exchange's page; read from an imported file, and each `url` carried in one imported without its key file); an entry with a `username` or `credential` is left out, and named ([MANAGED_EXCHANGE_CUSTODY.md](spec/MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)) |
| `connection.invitation_relay` | authored (recorded on accept) | authored (under Other settings, except its `turn` and `stun` lists, which are carried, shown there, and can be removed) | carried (recorded on accept; the browser relays through it on each re-run) |
| `connection.relay_registrar` | authored (`alcove config set`) | authored (under the coordination server; a notice names the enrollment step) | authored (enrolled under Relay registration; read from a file imported with its key file, left out of one imported alone, and named) |
| `connection.allowed_relays` | authored (`alcove config set`) | authored (under Other settings, and Allowed relays when accepting an invitation; the console writes it on acceptance and on a retry) | authored (Allowed relays on a saved exchange's page) |
| `connection.websocket_relay` | authored (`alcove config set`) | authored (under the coordination server) | authored (under Connection settings on a saved exchange's page; read from an imported file, and carried in one imported without its key file) |
| `connection.options.peer_timeout_ms` | authored | authored | carried with a notice (a browser run does not use it on `webrtc`) |
| `connection.options.inactivity_timeout_ms` | authored | authored | carried with a notice (a browser run does not use it on `webrtc`) |
| `connection.options.server_connect_timeout_ms` | authored | authored | carried with a notice (a browser run does not use it on `webrtc`) |
| `connection.options.max_reconnect_attempts` | authored | authored | carried with a notice (a browser run uses it on `sftp`, after its first connection) |
| `connection.options.poll_interval_ms` | authored | authored | carried with a notice |
| `connection.options.retain_files` | authored | authored | carried with a notice; set or removed when a saved exchange's page changes one folder to two, or back |
| `connection.options.ignore_files_older_than_ms` | authored | authored | carried with a notice |
| `connection.options.timestamp_in_filename` | authored | authored | as `connection.options.retain_files`, but kept with one folder where `peer_id` is set |
| `connection.options.lockless_rendezvous` | authored | authored | as `connection.options.retain_files` |
| `connection.options.peer_id` | authored | authored (a value holding [fields](#fields-in-peer_id) opens and is carried; the name control takes none) | carried with a notice; one with no field takes the date and time when a saved exchange's page changes one folder to two |
| `connection.options.connection_per_poll` | authored | authored | carried with a notice |
| `connection.options.write_without_renaming` | authored | authored | carried with a notice |
| `connection.provider_options` (sftp) | carried | carried (shown under Other settings, which can remove it) | carried with a notice (a credential in it as an `@path` only; a browser run does not use it) |
| `connection.provider_options` (webrtc) | not applicable | not applicable | refused |
| **[Authentication](#authentication)** | | | |
| `authentication.shared_secret` | not applicable | carried with a notice (a run does not use it) | refused |
| `authentication.expires` | not applicable | carried with a notice (a run does not use it) | refused |
| `authentication.token_max_age_days` | authored (`alcove config set`) | authored | authored |
| **[Signing](#signing)** | | | |
| `signing.mode` | authored (`alcove config set`) | authored | carried with a notice (a mode of `none` asks for no receipt and runs; `certificate` runs once imported with its key file and the signing key you choose for it) |
| `signing.identity_file` | authored (`alcove config set`, which warns where a replacement holds another signing key) | carried (shown under Other settings; an opened file's signed run starts only where it names a signing key in a folder the console reads one from); authored where a file that signs names none, or names the hand-off's placeholder | carried (the browser opens no file it names; imported with its key file, you load the signing key yourself or choose one already in the browser; the export names the file this browser offered where the configuration named none) |
| `signing.partner_fingerprint` | authored (recorded on accept, pinned on first contact, or written by `alcove config set`) | authored (under Other settings; recorded on accept, or pinned on first contact by any run) | carried (the fingerprint a run checks the partner against, once imported with its key file), and authored where none is set (pinned on first contact) |
| **Other top-level settings** | | | |
| `key_store` | authored (`alcove config set`, or the Vault flags for a new configuration) | authored | refused |
| `retention_disposition` | authored (`alcove config set`) | authored | authored |
| `include_own_columns` | authored (`alcove config set`) | authored | authored |
| `include_matching_key` | authored (`--include-matching-key` overrides it for one run) | authored | carried |
| `allowed_blank_columns` | authored (`alcove config set`, or `--allow-blank-column` for a new configuration) | authored (the "May be blank" checkbox) | authored (the "May be blank" checkbox at setup and on a saved exchange's page) |
| `csv_delimiter` | authored | authored | authored |
| `format_version` | authored (written by `alcove init`, `alcove invite`, and `alcove accept`, or by `alcove config set`) | not applicable | carried |
| `about` | carried | carried (shown under Other settings, which can remove it) | carried |
| **[Input metadata](#input-metadata)** | | | |
| `metadata` (`name`, `type`, `role`, `is_payload`) | authored (inferred, or saved by a successful run) | authored | carried with a notice |
| `metadata` (`description`) | carried | carried with a notice | carried with a notice |
| **[Data standardizing transformations](#data-standardizing-transformations)** | | | |
| `standardization` | authored (inferred, or saved by a successful run) | authored | carried with a notice |

A refused cell has one of these reasons:

- **The web application stores no credential and connects with this browser's own settings**, so a connection setting outside the locator the invitation named is refused on import; which settings and why: [MANAGED_EXCHANGE_RECORD.md](spec/MANAGED_EXCHANGE_RECORD.md#the-connection-block-credential-free-by-composition).
- **The console runs an opened file in place**, so its connection block runs as the file states it. What it refuses to open: [SERVER_JOB_CONFIGURATION.md](spec/SERVER_JOB_CONFIGURATION.md#what-it-refuses).
- **It belongs in the key file.** `authentication.shared_secret` and `authentication.expires` belong in the key file beside the configuration, not in the configuration, so the web application refuses a file that states either.

---

## Full example

The configuration below is a complete `alcove.yaml` of the kind the web application exports from a recurring exchange's **Run this from the command line** panel ([Exporting to the command line](MANAGED_EXCHANGE.md#exporting-to-the-command-line)). It is the inviting party's side of a WebRTC exchange between two agencies, matching on five keys and sending one column to the partner.

- **How the exchange was set up.** An invitation created in the web application's editor from an input file with the columns `client_id`, `first_name`, `last_name`, `dob`, `ssn`, `zip`, and `enrollment_date`: `enrollment_date` set to be sent to the partner, a legal agreement attached, and five of the keys broader matching selects left on. After the exchange it was saved as a recurring exchange with a 90-day limit on the shared secret's age and a retention note, then exported.
- **Placeholders.** `signaling.example.org`, `Example County Health Department`, and `EXAMPLE-MOU-0001` are placeholders, entered in place of a real server, name, and agreement before the export. The file contains no secret, since the shared secret is exported beside it in `alcove.key`, and no value from the input file. A current export can differ from it in its comments and in settings added since.

```yaml
format_version: 1
# How to reach your exchange partner. channel is one of sftp, filedrop (a
# shared mounted directory), or webrtc; the block each one takes is at
# https://github.com/georgetown-mdi/alcove/blob/main/docs/EXCHANGE_REFERENCE.md#connection-blocks-by-channel
connection:
  channel: webrtc
  server:
    host: signaling.example.org
    port: 443
    path: /api/
  role: inviter
  # Connection tuning, all optional; the defaults are shown below. Uncomment
  # and edit to change one.
  # During matching, each sign from the partner that it is still working
  # restarts the inactivity_timeout_ms wait, and the run ends after
  # 2 minutes with nothing from the partner.
  # options:
  #   peer_timeout_ms: 600000
  #   inactivity_timeout_ms: 3600000
linkage_terms:
  identity: Example County Health Department
  date: 2026-11-01
  algorithm: psi
  linkage_strategy: cascade
  output:
    expects_output: true
    share_with_partner: true
  deduplicate: false
  linkage_fields:
    - type: ssn
      name: ssn
      constraints:
        valid_only: true
        exclude:
          - "111111111"
          - "123456789"
    - type: ssn4
      name: ssn4
      constraints:
        valid_only: true
    - type: first_name
      name: first_name
      constraints:
        allowed_characters: "A-Z "
        affixes_allowed: false
    - type: last_name
      name: last_name
      constraints:
        allowed_characters: "A-Z "
        affixes_allowed: false
    - type: date_of_birth
      name: date_of_birth
    - type: zip_code
      name: zip_code
  linkage_keys:
    - name: SSN + LN + DOB
      elements:
        - field: ssn
        - field: last_name
        - field: date_of_birth
    - name: SSN + LN + FN1
      elements:
        - field: ssn
        - field: last_name
        - field: first_name
          transform:
            - function: substring
              params:
                start: 1
                length: 1
    - name: SSN4 + split(LN) + FN + DOB
      elements:
        - field: ssn4
        - field: last_name
          transform:
            - function: split_on
              params:
                delimiter: " "
                include_original: true
        - field: first_name
          transform:
            - function: filter_regex
              params:
                pattern: ^.{2,}$
        - field: date_of_birth
    - name: SSN4 + swap(LN, FN) + DOB
      elements:
        - field: ssn4
        - field: last_name
          transform:
            - function: filter_regex
              params:
                pattern: ^.{2,}$
        - field: first_name
          transform:
            - function: filter_regex
              params:
                pattern: ^.{2,}$
        - field: date_of_birth
      swap:
        - last_name
        - first_name
    - name: LN + FN + DOB + ZIP3
      elements:
        - field: last_name
        - field: first_name
          transform:
            - function: filter_regex
              params:
                pattern: ^.{2,}$
        - field: date_of_birth
        - field: zip_code
          transform:
            - function: zip3
  payload:
    send:
      - name: enrollment_date
    # receive is not set: the first exchange sets it to the payload columns your
    # partner declares it sends, and later exchanges refuse a partner that sends
    # a different list. Write receive: [] to receive none.
  legal_agreement:
    reference: EXAMPLE-MOU-0001
    purpose: Evaluation of the county home-visiting program
    expiration_date: 2027-12-31
metadata:
  - name: client_id
    type: identifier
    role: identifier
    is_payload: false
  - name: first_name
    type: first_name
    role: linkage
    is_payload: false
  - name: last_name
    type: last_name
    role: linkage
    is_payload: false
  - name: dob
    type: date_of_birth
    role: linkage
    is_payload: false
  - name: ssn
    type: ssn
    role: linkage
    is_payload: false
  - name: zip
    type: zip_code
    role: linkage
    is_payload: false
  - name: enrollment_date
    type: other
    role: payload
    is_payload: true
standardization:
  - output: ssn
    input: ssn
    steps:
      - function: trim_whitespace
      - function: filter_regex
        params:
          pattern: ^[0-9 \-\x{2010}-\x{2014}\x{2212}]*$
      - function: replace_regex
        params:
          pattern: "[^0-9]"
          replacement: ""
      - function: null_if
        params:
          value: ""
      - function: pad_left
        params:
          length: 9
      - function: filter_regex
        params:
          pattern: ^\d{9}$
      - function: filter_regex
        params:
          pattern: ^0{0,2}[1-9]
      - function: filter_regex
        params:
          pattern: ^(?:[0-578]|6[0-57-9]|66[0-57-9])
      - function: filter_regex
        params:
          pattern: ^\d{3}(?:[1-9]\d|\d[1-9])
      - function: filter_regex
        params:
          pattern: "[1-9]\\d{0,3}$"
      - function: null_if
        params:
          values:
            - "000000000"
            - "111111111"
            - "222222222"
            - "333333333"
            - "444444444"
            - "555555555"
            - "666666666"
            - "777777777"
            - "888888888"
            - "999999999"
            - "012345678"
            - "123456789"
            - "234567890"
            - "345678901"
            - "456789012"
            - "567890123"
            - "678901234"
            - "789012345"
            - "890123456"
            - "901234567"
            - "876543210"
            - "987654321"
            - "098765432"
            - "109876543"
            - "210987654"
            - "321098765"
            - "432109876"
            - "543210987"
            - "654321098"
            - "765432109"
            - "078051120"
            - "219099999"
            - "111223333"
      - function: replace_regex
        params:
          pattern: ^(?:\d*9{7}|0{0,2}[1-9]\d*0{7})\d*$
          replacement: ""
      - function: null_if
        params:
          value: ""
    max_people_per_value: 1
  - output: ssn4
    input: ssn
    steps:
      - function: trim_whitespace
      - function: filter_regex
        params:
          pattern: ^[0-9 \-\x{2010}-\x{2014}\x{2212}]*$|(?:[0-9][
            \-\x{2010}-\x{2014}\x{2212}]*){4}$
      - function: replace_regex
        params:
          pattern: "[^0-9]"
          replacement: ""
      - function: null_if
        params:
          value: ""
      - function: pad_left
        params:
          length: 9
      - function: null_if
        params:
          values:
            - "000000000"
            - "111111111"
            - "222222222"
            - "333333333"
            - "444444444"
            - "555555555"
            - "666666666"
            - "777777777"
            - "888888888"
            - "999999999"
            - "012345678"
            - "123456789"
            - "234567890"
            - "345678901"
            - "456789012"
            - "567890123"
            - "678901234"
            - "789012345"
            - "890123456"
            - "901234567"
            - "876543210"
            - "987654321"
            - "098765432"
            - "109876543"
            - "210987654"
            - "321098765"
            - "432109876"
            - "543210987"
            - "654321098"
            - "765432109"
            - "078051120"
            - "219099999"
            - "111223333"
      - function: replace_regex
        params:
          pattern: ^(?:\d*9{7}|0{0,2}[1-9]\d*0{7})\d*$
          replacement: ""
      - function: null_if
        params:
          value: ""
      - function: pad_left
        params:
          length: 4
      - function: extract_regex
        params:
          pattern: (\d{4})$
      - function: filter_regex
        params:
          pattern: ^\d{4}$
      - function: null_if
        params:
          values:
            - "0000"
            - "1111"
            - "2222"
            - "3333"
            - "4444"
            - "5555"
            - "6666"
            - "7777"
            - "8888"
            - "9999"
  - output: first_name
    input: first_name
    steps:
      - function: trim_whitespace
      - function: squash_spaces
      - function: remove_accents
      - function: replace_separators_with_spaces
      - function: remove_non_ascii
      - function: to_upper_case
      - function: remove_affixes
      - function: remove_punctuation
      - function: squash_spaces
      - function: trim_whitespace
      - function: filter_regex
        params:
          pattern: "[A-Z]"
      - function: null_if
        params:
          values:
            - DR
            - MISS
            - MR
            - MRS
            - MS
            - MX
            - PROF
            - PROFESSOR
            - SIR
            - FRAU
            - HR
            - MONSIEUR
            - IND
            - MISC
      - function: null_if
        params:
          values:
            - UNKNOWN
            - UNK
            - GIRL
            - TWIN
            - FEMALE
            - TRAUMA
            - REFUSED
            - ANONYMOUS
            - NONE
            - TEST
            - BABY
            - BOY
            - MALE
            - BABY BOY
            - BABY GIRL
            - BB
            - BG
            - FNU
            - UNKNOWN MALE
            - UNKNOWN FEMALE
            - TWIN A
            - TWIN B
    null_if_last_name:
      values:
        - JOHN
        - JANE
      last_names:
        - DOE
  - output: last_name
    input: last_name
    steps:
      - function: trim_whitespace
      - function: squash_spaces
      - function: remove_accents
      - function: replace_separators_with_spaces
      - function: remove_non_ascii
      - function: to_upper_case
      - function: remove_affixes
      - function: remove_punctuation
      - function: squash_spaces
      - function: trim_whitespace
      - function: filter_regex
        params:
          pattern: "[A-Z]"
      - function: null_if
        params:
          values:
            - DR
            - MISS
            - MR
            - MRS
            - MS
            - MX
            - PROF
            - PROFESSOR
            - SIR
            - FRAU
            - HR
            - MONSIEUR
            - IND
            - MISC
      - function: filter_regex
        params:
          pattern: ^.{2,}$
      - function: null_if
        params:
          values:
            - UNKNOWN
            - UNK
            - GIRL
            - TWIN
            - FEMALE
            - TRAUMA
            - REFUSED
            - ANONYMOUS
            - NONE
            - TEST
  - output: date_of_birth
    input: dob
    steps:
      - function: trim_whitespace
      - function: remove_non_ascii
      - function: parse_date
        params:
          input_format: YYYY-MM-DD
          output_format: YYYYMMDD
      - function: filter_regex
        params:
          pattern: ^(?:19|[2-9])
      - function: null_if
        params:
          values:
            - "19000101"
            - "19010101"
  - output: zip_code
    input: zip
    steps:
      - function: replace_regex
        params:
          pattern: "[^0-9]"
          replacement: ""
      - function: substring
        params:
          start: 1
          length: 5
      - function: null_if
        params:
          value: ""
      - function: pad_left
        params:
          length: 5
      - function: filter_regex
        params:
          pattern: ^0{0,2}[1-9]
      - function: null_if
        params:
          values:
            - "00000"
            - "99999"
            - "88888"
authentication:
  token_max_age_days: 90
retention_disposition: Results filed in the program evaluation share; deleted after 3 years
```

Each field of the example, and where its reference entry is:

| Field | In this example | Reference |
|-------|-----------------|-----------|
| `format_version` | Version 1 of the configuration format. | [`format_version`](#format_version) |
| `connection.channel` | `webrtc`: a recurring exchange in the web application runs over WebRTC. | [`connection.channel`](#connectionchannel) |
| `connection.server` | The peer coordination server the invitation named, by `host`, `port`, and `path`. | [`connection.server`](#connectionserver) |
| `connection.role` | `inviter`: this party's side, written by the export. The partner's configuration has `acceptor`. | [`connection.role`](#connectionrole) |
| `connection.options` (commented out) | The two timeouts at their WebRTC defaults, for you to uncomment and change. | [`connection.options`](#connectionoptions) |
| `linkage_terms.identity` | This party's self-asserted name, shown to the partner and written into both exchange records. | [`linkage_terms.identity`](#linkage_termsidentity) |
| `linkage_terms.date` | The day the terms were made. A different date on the partner's side does not stop a run; the run states both. | [`linkage_terms.date`](#linkage_termsdate) |
| `linkage_terms.algorithm` | `psi`: the matched records are revealed, not only how many there are. | [`linkage_terms.algorithm`](#linkage_termsalgorithm) |
| `linkage_terms.linkage_strategy` | `cascade`: the keys run one at a time, in the order listed. | [`linkage_terms.linkage_strategy`](#linkage_termslinkage_strategy) |
| `linkage_terms.output` | Both parties receive the result. | [`linkage_terms.output`](#linkage_termsoutput) |
| `linkage_terms.deduplicate` | `false`: this party's records are not grouped, so with a partner's `false` the match is one-to-one. | [`linkage_terms.deduplicate`](#linkage_termsdeduplicate) |
| `linkage_terms.linkage_fields` | The six standardized fields the keys read, each with its `name`, `type`, and the `constraints` the built-in rules give it. `ssn4` has no column of its own: its cleaning reads the `ssn` column. | [`linkage_terms.linkage_fields`](#linkage_termslinkage_fields), [Constraints](#constraints) |
| `linkage_terms.linkage_keys` | Five built-in keys, in the order they run. Each element names a `field` and any `transform` steps applied to it. | [`linkage_terms.linkage_keys`](#linkage_termslinkage_keys), [Transform steps](#transform-steps) |
| `SSN + LN + FN1` | A `substring` step keeps the first letter of the first name. | [String transformation](#string-transformation) |
| `SSN4 + split(LN) + FN + DOB` | A `split_on` step with `include_original` makes the whole last name and each of its parts a candidate value, so `GARCIA LOPEZ` also matches `GARCIA` and `LOPEZ`. | [Fan-out (multi-value fields)](#fan-out-multi-value-fields) |
| `SSN4 + swap(LN, FN) + DOB` | `swap` also matches a record whose first and last names are reversed. | [Swapped keys](#swapped-keys) |
| `LN + FN + DOB + ZIP3` | A `zip3` step matches on the three-digit ZIP area. | [String transformation](#string-transformation) |
| `filter_regex` with `^.{2,}$` | Drops a one-letter first name, as every built-in rule on the whole first name does. The swapped key gives the last name the same step, since the two elements it swaps take the same steps. | [The built-in rules](#the-built-in-rules) |
| `linkage_terms.payload.send` | `enrollment_date`, the one column this party sends for its matched records. | [`linkage_terms.payload`](#linkage_termspayload) |
| `linkage_terms.payload.receive` (unset) | Left out, with the comment the export writes, so the first run records the columns the partner sends. | [Leaving `payload.receive` unset](#leaving-payloadreceive-unset) |
| `linkage_terms.legal_agreement` | The agreement's `reference`, the `purpose` of this exchange, and its `expiration_date`, each checked against the partner's. | [`linkage_terms.legal_agreement`](#linkage_termslegal_agreement) |
| `metadata` | One entry per input column, with its `name`, `type`, `role`, and `is_payload`. `client_id` indexes the records, and `enrollment_date` is the one column sent. | [Input metadata](#input-metadata), [Column fields](#column-fields) |
| `standardization` | One entry per linkage field: `output` names the field, `input` the column it is read from, and `steps` the cleaning, the per-type defaults the editor starts from. | [Data standardizing transformations](#data-standardizing-transformations), [Step fields](#step-fields), [Available functions](#available-functions) |
| `parse_date` on `date_of_birth` | `input_format: YYYY-MM-DD`, the layout the editor found in the file's `dob` column. | [Available functions](#available-functions) |
| `max_people_per_value` on `ssn` | Drops an SSN that more than one person in this party's file has. | [Transformation fields](#transformation-fields) |
| `null_if_last_name` on `first_name` | Drops the first name `JOHN` or `JANE` beside the last name `DOE`. | [Transformation fields](#transformation-fields) |
| `authentication.token_max_age_days` | `90`, the limit chosen when saving the recurring exchange: a shared secret unused for 90 days expires. | [`authentication.token_max_age_days`](#authenticationtoken_max_age_days) |
| `retention_disposition` | The retention note entered when saving the recurring exchange, written into this party's exchange record only. | [`retention_disposition`](#retention_disposition) |

Optional settings this exchange did not set, such as [`signing`](#signing) and [`include_own_columns`](#include_own_columns), are absent from the file.

## See also

- [DESIGN.md](DESIGN.md) - overview of exchange specification purpose and its four components
- [EXCHANGE_RECORD.md](spec/EXCHANGE_RECORD.md) - the self-attested exchange record this specification's governance fields and `retention_disposition` pointer feed into
- [DEFAULT_STANDARDIZATION.md](spec/DEFAULT_STANDARDIZATION.md) - the per-type default cleaning pipelines and the column-name inference table, for a configuration that authors no `standardization` or `metadata` block
- [PROTOCOL.md](spec/PROTOCOL.md) - how linkage terms parameterize the PSI protocol
- [DESIGN.md](DESIGN.md#channels) - the channels the `connection` block chooses among
- [DEPLOYMENT.md](DEPLOYMENT.md) - operating the supporting services referenced in `connection` fields
- [CLI.md](CLI.md) - CLI commands and configuration files that consume this specification
