---
title: "Web Acceptance and Consent"
---

# Web acceptance and consent

This document specifies what the web application shows and enforces for the party that accepts an invitation, from opening the link to launching the exchange: the consent review, the consent gate, the confirm-your-columns step and its launch checks, the terms the exchange runs, and the progress shown while one matching step runs.
It also specifies how the inviting party composes an invitation ([Web invitation](#web-invitation)).
It does not cover the token's encoding and decode checks (see [INVITATION_TOKEN.md](INVITATION_TOKEN.md)), or the command line tool's accept (see [CLI.md](../CLI.md)).
Intended readers are developers and security auditors.

The acceptor opens the invitation deep link, or pastes the link or the invitation text into the start page's "Review invitation" box; either way the token is in the URL fragment, which never reaches the server.
Decoding the token enforces the invitation's expiry: an expired or invalid token fails closed, with no consent action offered.
So does a token holding [a setting no exchange can use](INVITATION_TOKEN.md#accepting) or [a character its endpoint may not hold](INVITATION_TOKEN.md#characters-an-endpoint-may-not-hold), whose refusal names the setting and says to ask the partner for a new invitation.
Where step settings Alcove ignores are all that is refused, it says instead to ask the partner to set up a new exchange and send its invitation.
On the hosted build, where accepting runs the exchange in the browser, so does an invitation whose terms leave neither party expecting a result or whose legal agreement has expired.
No rendezvous, key-exchange handshake, or PSI frame is set up before consent commits.

## The consent review

The proposed terms are organized around an always-visible core, in this order:

- **What you disclose** -- the acceptor's own outbound send and any request for its data;
- **What the exchange produces** -- the matching method and who receives the result;
- **What you receive** -- the inbound partner data;
- **How records are matched** -- the linkage strategy and the matching keys.

An attached legal agreement is shown last in the core, whole (its reference, purpose, and expiry). Each tier is a labelled group that assistive technology can navigate.

Detail sits behind two collapsed disclosures: "Matching strategies" (one further disclosure per linkage key, holding its elements, transforms, and swaps) and "Other details" (field constraints, payload columns, and the duplicate-matching settings: what the invitation declares for the inviting party's side, and the control for your own). While "Other details" is collapsed, a line beneath its toggle says so for each party that turned duplicate matching on. While collapsed, a disclosure's content is hidden from assistive technology. The fields the keys match on are summarized above the matching detail; that summary and each key's one-liner are derived from the schema-validated field types, not the partner's key or field names, except that a common ID is followed by its field name, escaped and in quotes.

The ledger's "Matched on" row, beside every step and on the finished exchange, shows how many keys there are ("3 matching keys"), closed at first, and opens to the keys by the names the inviting party gave them. A name need not describe the fields a key uses, so a key that is not a built-in one is followed by the fields it matches on, in the words of its one-liner: `3. "New key" (SSN - last name)`. The name of a key that is not built in stands in quotes, with a quote inside it escaped, so it cannot pass for the fields.

- **What counts as built in.** The key equals the built-in key of its name in every member: its elements in order, each with its transforms and fuzzy comparison, its swap, and its missing-field condition. Every field it reads is also declared exactly as the built-in field, type and constraints included (`linkageKeyIsBuiltIn`, `packages/standardization/src/builtInLinkageTerms.ts`). A key that borrows a built-in name but differs anywhere shows its fields, and so does a built-in key's definition under another name.
- **What the fields show.** Each field by its type, with one mark where its cleaning or fuzzy comparison changes what matches ("last name (partial)"), then whether two of them match in either order, and a missing-field condition's field. The mark names the kind of change, not its settings, and a step that only normalizes a value has none; "Matching strategies" lists every step with its parameters. A field whose cleaning drops every record has no mark either, unless a step expands its value into several match candidates; the step where the acceptor confirms its columns reports that key.
- **What is cut.** A long key name is cut short. The fields never are, beyond the display bound on a common ID's name.

The row's explanation says that the partner named the keys and that "Matching strategies" lists the fields of every key.

A transform's parameters are displayed as the invitation declares them, sanitized for display (cut at a visible truncation marker, and escaped; see [DISPLAY_ESCAPE.md](DISPLAY_ESCAPE.md#display-sanitization-escape-format)). What runs can differ from what is displayed in one way ([TRANSFORM_PARAMETER_BOUNDS.md](TRANSFORM_PARAMETER_BOUNDS.md#transform-parameter-declared-types)): a literal a step injects or compares (a `replace_regex` replacement, a `null_if` value, a `pad_left` fill character, or a `coalesce` default) runs in its NFC-normalized form. An invitation is refused at decode when:

- a step declares a parameter its function cannot read as written;
- a regex step declares no pattern, or a `split_on` step declares no delimiter, since the function has no default to fall back on;
- private key material sits in a parameter value, a parameter name, a step's function name, or the inviting party's own name;
- a step declares more parameters than its line shows;
- a `null_if` step declares both `value` and `values`.

The core also shows a count of the columns the invitation requests from the acceptor (under "What you disclose") and a count of the columns it will send the acceptor for matched records (under "What you receive", omitted when it sends nothing). Every payload-column count names its direction first. A `single-pass` strategy is shown always-visible with the disclosure note the inviter saw; `cascade` is not flagged.

On this review a fixed line states that the acceptor's own send is confirmed later, when it confirms its columns. The send summary on that step names the columns marked to send as the acceptor's own file's headers, each inside a bidi isolate; every name the invitation declares stays escaped. A send of nothing, and a direction under which nothing is transmitted at all, each say so.

## Consent gate

Having reviewed the terms, the acceptor gives affirmative consent (a checkbox plus its name) and chooses its own CSV on the consent step. Both consent and a name are required before the browser parses the file, so choosing a file never pre-empts the consent gate. On the console, choosing a mounted file profiles it on the server before consent, and consent still gates the step that follows.

The heading ("Invitation from &lt;name&gt;") has a fixed-copy note marking the counterparty identity unverified: the name is free text the sender typed, held in an invitation accepted on a transcription checksum rather than an authenticity guarantee. It informs the decision without gating it and shows on the pre-consent review only. A line under the consent step's heading reminds that the invitation should have reached the acceptor over a trusted channel. All partner-controlled text in the terms is escaped at display (see [SECURITY_DESIGN.md](../SECURITY_DESIGN.md), "Channel security").

## Confirm your columns

Once consent commits and the file parses, the acceptor confirms its columns through the same column metadata grid the inviter uses (see [Customizing the terms](#customizing-the-terms)), with a running summary of which columns will be sent and a live count of how many agreed linkage keys the current mapping satisfies. A file whose columns fall short of the terms lands here, where the operator remaps columns in place. No column starts sent: a record identifier column, whatever its name ([inference rules](../EXCHANGE_REFERENCE.md#input-metadata)), starts not sent, and the operator can set it sent. A column that inference does not recognize is listed as ignored until the operator marks it sent.

Every pre-launch check in the browser applies the rule the run itself enforces: an exchange is refused unless the input satisfies **every** agreed linkage key and none of them declares cleaning that drops every record. Missing coverage is remapped in the quick-fix mapper above the launch button. A key whose cleaning drops every record came with the invitation, so its remedy is a corrected invitation from the partner.

A column a linkage key matches on with no value in any row ([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#columns-that-may-be-blank)) closes the launch, naming the column, until the operator chooses another file, maps another column, or ticks "May be blank" under it. A Social Security number column that holds only the last four digits closes it the same way, and the step says that is what the column holds; it does not offer the last-four type, since the terms are the invitation's. The step reads this from its own whole-file check. While that check runs, or where it fails, the launch is open and the run decides, before it connects.

Column names are the operator's own file's headers, shown verbatim inside a bidi isolate wherever this step names one, and not escaped (the boundary is documented in `apps/web/src/components/ColumnName.tsx`). Text-direction control characters were removed at read, and a notice names the positions that changed. A header too long to display is cut and marked. Whether a column name is too long to send is a separate bound on the columns marked to send: its notice names the column positions and closes the launch until they are resolved, and unmarking the column clears it. The console's file picker, the Cleaning tab, and the command line tool's accept prompt escape the same headers instead (see [CLI.md](../CLI.md)).

The Cleaning tab, reached from the accept ledger's Customize row, is the inviter's cleaning editor: an ordered, editable list of steps with a live before-and-after preview over a sample of the operator's rows. A whole-file check catches a failure the sample cannot show: a field with no value in any row, which otherwise looks like a genuine non-match. Where a run would stop over the field, the tab shows a coverage alarm, announces it and counts it on the Customize row; the alarm does not itself block, and the launch is closed as above. Where the column is marked "May be blank", or no linkage key matches on the field, the tab states it in a neutral line, with no count and no announcement. The console's and the invite page's Cleaning tabs decide this the same way, from the keys turned on.

A linkage key whose own cleaning can never produce a value (for example a `parse_date` whose input format omits a component) is stated once, on this step beside the column verdict, not on the Cleaning tab. The launch is closed while it stands, and the remedy is to agree on terms over keys and fields both files can supply.

Constraint violations are reported but not enforced. What blocks launching from this step is a malformed or incomplete cleaning step or shared-value limit, alongside the satisfiability and single-identifier checks, the same gate applied on the inviter's side.

An invitation may declare which columns the inviting party accepts from this party. Where the marks differ from that declaration, the step shows an informational notice listing the columns at issue and does not hold the launch. Before any data is sent, the inviting party's run is offered the difference as a terms change ([When your partner's terms change](../CLI.md#when-your-partners-terms-change)): a run that can ask its operator asks, and one that cannot, such as a one-off exchange in the web app, stops the exchange there. Where the declaration names a column this file has but does not send, the notice offers the setting that sends it: a column the file matches on as used to match and sent, the file's record identifier as the identifier sent to the partner, and any other column as sent. While the column settings hold more than one record identifier, each such column is offered as sent, and no other column changes. The declared names are the partner's, so they are escaped; the notice lists a fixed number and counts the rest, and the offer is read from the whole declared set.

A declaration that accepts no column at all is handled the same way while a column is marked to send and the inviting party is entitled to the matched result. Where that party is entitled to no result, nothing is transmitted whatever the marks say, and the step says nothing. The command line tool reports that case on its own acceptance path (see [CLI.md](../CLI.md)).

The disabled launch control states what closed the launch, tied to the control for keyboard and screen-reader users, and the reason is announced when it arises mid-session.

Raw patterns run under a bounded, non-backtracking engine, so a pathological pattern cannot freeze the tab; raw patterns inside a partner-authored, token-embedded key transform stay read-only, bounded by the wire dialect (see [TRANSFORM_REGEX_DIALECT.md](TRANSFORM_REGEX_DIALECT.md#transform-regular-expression-dialect)).

The running send summary is the last look before launch; there is no separate confirmation. The metadata and cleaning the acceptor prepares are per-party and local, so they change only its own match rate and disclosure, never the agreed terms.

## Running the agreed terms

The exchange runs the inviter's terms with the acceptor's identity substituted and its output direction mirrored: the acceptor's "receives output" is the inviter's "shares with partner" and vice versa, so a one-sided invitation agrees rather than aborting.

The acceptor's own `deduplicate` is never taken from the invitation: no invitation can put the acceptor on the "many" side. The accept screen offers the accepting party its own value, off by default and stated on the terms it reviews, so a deduplicating invitation runs many-to-one with the inviter as the "many" side unless the accepting party declares its own side too. Where both parties deduplicate, the exchange resolves to many-to-many, which both linkage strategies match. A combination the run would refuse is refused at the screen, naming what to change. The value the accepting party consents to is the value its exchange presents: a control moved after consent holds the launch until the operator accepts again or restores the accepted value. The inviter's own side is bound to what the invitation declared: an inviter presenting a different value at the terms exchange is refused before any key or payload moves.

When the agreed terms give a party no result, the exchange withholds from that party, in both the web app and the CLI, both the matched result table and the partner's payload columns; a non-receiving helper is sent none of the partner's payload values and fails closed if it is sent any. Under `psi` it does still learn which of its own records matched (membership), except in a single-pass run that withholds its half of the matched-pair table; a count-only exchange discloses nothing of the kind, since the party it gives no count computes none and is sent none. The consent copy marks both result-sharing lines enforced:

- the viewer's own non-receipt: it is sent none and fails closed on any it is sent;
- the partner's non-receipt: the partner is the sender ([Role resolution and work minimization](TERMS_EXCHANGE.md#role-resolution-and-work-minimization)), is sent none of the viewer's payload columns, and saves no result ([one-sided-disclosure.md](../notes/one-sided-disclosure.md)). The partner's "No" also states the membership disclosure a `psi` exchange makes, and the partner's "Yes" notes that the agreement, not the tool, governs the result's use.

A sentence that qualifies a headline is shown at the same visibility level as that headline:

- Under `psi-c` the matching method is one sentence: Alcove shows only how many records the parties have in common, never which ones. Beside it the terms state that no columns are sent in either direction. What either party's software could work out is in [PSI_C.md](PSI_C.md#what-each-party-learns-and-on-what-basis) and [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#count-only-exchanges), not on the page.
- The deduplicate and fuzzy-comparison headlines sit inside a disclosure with what qualifies each. While the one holding the deduplicate headline ("Other details") is closed, one line outside it states that duplicate matching is on, where either party turned it on, and what the match reveals is inside. The fuzzy line is flagged only where the exchange will refuse the terms outright, under a linkage strategy that cannot match several values per record. The deduplicate line states what a deduplicating match reveals.
- Which deduplicate statement is shown follows the invitation's output direction. Where the result is shared with the accepting party, that party learns, for each of its own matched records, how many of the inviting party's records share the matched value and which rows they are -- as a count and row positions rather than the value, and as that party's own unverified declaration. Where the inviting party is the sole receiver, the accepting party is sent no result and is shown no group sizes or row positions.
- Beside it: the matching rounds do bring the grouping to the accepting party's software, and it is the client, not the wire, that keeps it off that operator's screen.
- Also beside it: accepting turns deduplication on for the inviting party alone, leaving the accepting party's own records ungrouped; more of the accepting party's records can match than in a plain one-to-one run, each disclosing its membership and any payload columns that party sends; and the per-party configuration sets the other direction.

The rendezvous peer-id derivation that places the two parties on the connection is specified in [KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation).

## While the matching step runs

On a large file one matching operation can run for minutes with nothing sent or received. A browser party conducting the exchange shows, beneath the current stage, the step's name where the stage does not give it, how many values the step covers, how many it has processed and their share once the step reports a count, and how long it has been running, updated each second. While this party waits on its partner's step, the line shows the partner's percentage when the partner states one. Otherwise, between steps and on an exchange the console conducts through the command-line tool, only the stage is shown. The command line reports the same figures its own way: [CLI.md](../CLI.md#progress-while-a-long-run-works).

Under count-only terms the figure is the values the round masks, and the count the run reports is at most that figure.

## Web invitation

On the web, the inviting party composes an invitation from its own data file. The browser reads the file locally and derives the invitation's linkage terms from the file's columns: the default terms, narrowed to the keys those columns can satisfy. The acceptor reviews and consents to those derived terms, and the inviter's own half of the exchange runs on the same terms and the same parsed rows.

### Quick path

The inviter chooses a CSV and enters its name, then follows a short required sequence -- choose the file, confirm what it discloses, review and create -- with the default terms filled in from the file.

- Composing fails closed before any setup secret is created: a file that cannot be read, or that cannot satisfy every linkage key the terms would declare, produces no invitation. This is the rule the run itself enforces.
- Once the invitation is created, the share step shows the invitation's link to send out of band, its expiry, and the proposed terms summary, and waits for the acceptor to connect. The bare code is offered as well only when the partner will accept through the command-line tool, whose accept takes the code alone; a browser partner is sent a message holding the link, offered first, or the link alone or in a file, and can paste the whole link on the start page.
- The interface previews only the leading and trailing characters of a copy-only value; the full value goes to the clipboard and is shown behind an explicit reveal. On connect the share block gives way to the run status.

Once a file is chosen, the sequence also shows which columns will be sent to the partner for matched rows, adjustable before creating. This informs and does not gate: the displayed set is derived from the same predicate the exchange transmits on, and when no column would be sent it says so. Those columns are also declared in the invitation's payload data dictionary, so the partner's consent screen lists them as columns it will receive.

The names shown are the inviter's own file's headers. Each is shown inside a bidi isolate rather than escaped, as on the acceptor's [Confirm your columns](#confirm-your-columns) step. Text-direction control characters are removed from headers when the file is read, and a notice beside the file names the column positions that changed (see [CSV header sanitation](PARSED_INPUT_BOUNDS.md#csv-header-sanitation-at-ingestion)). A name that reaches a screen through the invitation summary, such as the consent preview of the send this invitation declares, is escaped, as everything from that summary is.

### Customizing the terms

Every part of the default terms is adjustable in place; there is no separate advanced screen. Customization starts from the file's derived values, so it needs the CSV first, and previews the terms with the same component the acceptor's consent screen uses. Validation runs through the linkage-terms schema the exchange enforces; creating is blocked until the terms are valid, every enabled key is satisfiable by the inviter's columns, and no key declares cleaning that drops every record. The inviter can set:

- its name, on the file step, and the invitation duration, on the review-and-create step;
- what the exchange produces -- the matching method, then who receives the matched results: both parties, only the inviter, or only the partner ("neither receives" is not offered) -- at the top of the confirm-disclosure step, grouped as the consent review groups them, ahead of the column choices both constrain;
- a column metadata grid mapping each column to a semantic type and one disclosure choice (used to match, record identifier, sent to your partner, or ignored), and naming each Common ID, which the partner sees beside its type, on the confirm-disclosure step;
- which linkage keys are active and in what order, with a per-key indicator of whether the inviter's columns satisfy it, plus the linkage strategy, in the Matching keys tab. Choosing `single-pass` over the default `cascade` shows its disclosure tradeoff (fewer round trips over a high-latency channel in exchange for disclosing more) and writes terms stating that choice, which both parties must agree on or the exchange aborts. The disclosure mechanics are in [PROTOCOL.md](PROTOCOL.md);
- an optional legal agreement -- a reference, with a purpose and an expiration date where the agreement states them -- shown to the partner before they accept, in an Agreement tab.

Per-field data cleaning is set in a Cleaning tab: the inviter authors each field's cleaning steps, raw regular-expression steps included (each marked "advanced"), and chooses which column feeds it. A whole-file coverage warning is shown, and a malformed step blocks creation, as in the acceptor's cleaning editor (see [Confirm your columns](#confirm-your-columns)).

The matching algorithm is selectable, `psi` or count-only `psi-c`; a count-only draft that deduplicates, sends columns, or splits a value in the inviter's own cleaning blocks generation and names what to change, and the count-only choice states that it is intended only for research. Deduplication is selectable and declares the inviting party's own side alone; generation is blocked only under the linkage strategy that cannot match it. Fuzzy comparison is chosen per element in an expert key (below).

### Expert authoring and import/export

Expert mode adds building linkage keys element by element (each element's field chosen from the declared columns, with a typed-parameter transform pipeline and a two-of-N "match in either order" swap), adding a second field of one semantic type bound to a different column (for example a maiden and a current name), and a JSON/YAML import/export of the whole terms document, validated the same way.

Import refuses a document whose keys use a custom per-field constraint. The check runs on the keys as the inviter's columns build them, so a key that loads disabled is not checked. The rest of an imported declaration is re-emitted as declared, including field order, unreferenced fields, and an empty constraints object. An imported key that references a field the inviter's columns cannot supply loads disabled but visible, so the remaining keys still generate.

### Per-party disclosure

Column disclosure and cleaning are per-party and local: they are threaded into the inviter's own half of the exchange, never embedded in the invitation, so they change only what the inviter discloses and its own match rate, not the agreed terms the acceptor consents to. See [SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality) for how the derived terms disclose column shape (never row values) to the recipient.
