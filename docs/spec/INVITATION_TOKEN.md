---
title: "Invitation Token"
---

# Invitation token

This document specifies the invitation token: the encoded string an inviting party hands its partner out of band to set up an exchange.
It covers the encoding and its checksum, the token's fields and their rules, the connection endpoint's per-channel layout, the size bounds, the checks a minter applies, and the checks a receiver applies, in order, each with the constant or function that applies it.
It is the implementation-level complement to [Invitation contents and confidentiality](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality) in SECURITY_DESIGN.md, which covers what an invitation contains, why it is confidential, and its lifetime policy.
It does not cover the fields of the linkage-terms document the token includes (see [EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#linkage-terms)) or that document's bounds (see [PARSED_INPUT_BOUNDS.md](PARSED_INPUT_BOUNDS.md), [TRANSFORM_REGEX_DIALECT.md](TRANSFORM_REGEX_DIALECT.md) and [TRANSFORM_PARAMETER_BOUNDS.md](TRANSFORM_PARAMETER_BOUNDS.md)).
It does not cover the split-directory role swap or the meaning of the retain-mode declaration (see [FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#split-inboundoutbound-directories)), the relay locator's url grammar (see [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)), how the shared secret is generated and rotated (see [SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md)), or how an accepted token becomes a key file and a connection (see [EXCHANGE_FILE.md](EXCHANGE_FILE.md#channel-binding-semantics)).
Intended readers are security auditors and implementors.

The encoder and decoder are `encodeInvitation` and `decodeInvitation` in `packages/exchange-file/src/invitation.ts`, the module every constant and schema below is defined in unless another is named.
The token is partner-supplied input: an accepting party decodes a string an unauthenticated counterparty wrote.

## Encoding

```
encoded  = BODY || CHECKSUM
BODY     = base64url(utf8(JSON(token)))
CHECKSUM = base64url(SHA-256(utf8(JSON(token)))[0..4])
```

`base64url` is the URL-safe alphabet (`A-Z`, `a-z`, `0-9`, `-`, `_`) with no `=` padding.
The checksum is the first 4 bytes of the SHA-256 digest of the same UTF-8 bytes `BODY` encodes, which unpadded base64url always writes as 6 characters (`CHECKSUM_CHARS`).
There is no separator: a decoder takes the last 6 characters as the checksum and the rest as the body.

The JSON is `JSON.stringify` of the token as the mint schema parsed it, so it has no insignificant whitespace, and only the schema's own fields reach it.
Every key is camelCase, at every depth, the linkage terms and the connection endpoint included.
No canonical form is involved: the checksum covers the exact bytes the encoder wrote, and the decoder reads the members in any order.

The checksum detects transcription errors only.
Anyone can recompute it over any payload, so it gives no integrity or authenticity against a party who writes a token on purpose.

### How the string travels

The encoded string is passed as a bare code or inside a web application accept link, `<origin>/accept#<encoded>`, where `/accept` is `INVITATION_ACCEPT_ROUTE_PATH`.
The token sits in the URL fragment, so a browser does not send it to the server.

### Reading an invitation from text

A pasted or saved invitation may arrive wrapped by an email or chat client, or inside a message.
Every reader of one -- the web paste field, the CLI's invitation argument or `@`-file (`apps/cli/src/invitationText.ts`), which the console's [invitation file route](SERVER_JOB_CONFIGURATION.md#reading-an-invitation-file) runs, and the console's held invitation, read once to key its pair -- reads it with `readInvitationText` (`packages/exchange-file/src/invitation.ts`), which decodes nothing:

1. **Bound** (`tooLong`): a text longer than `MAX_RAW_INVITATION_LENGTH` (**131,072** characters, twice the encoded bound) is refused without being scanned.
   The CLI's `@`-file reader (`resolveAtSignRef`, `apps/cli/src/util/atSignRefs.ts`) reads the whole file before this bound, so a large file costs one command's memory: a 200 MB file peaked at 517 MB before its `tooLong` refusal (measured 2026-12-25, Node 26.15.1 on arm64 Linux).
   The web and console readers refuse a file over `MAX_RAW_INVITATION_LENGTH` bytes before reading it.
2. **Links**: an accept link is found by its `/accept#` anywhere in the text, with any whitespace between the marker's characters ignored.
   Its invitation is the characters from `A-Z`, `a-z`, `0-9`, `-` and `_` after the marker, with the whitespace between them removed, up to the first blank line (two line breaks with only whitespace between them) or the first other character.
   The link's origin is the text before the marker back to the nearest whitespace, from the last `http://` or `https://` in it; it is used only for the web application's demo-site refusal.
   A query may stand between the `/accept` and the `#`, as a mail program's tracking parameters do: a question mark and then any characters but whitespace and `#`.
   Such a query is ignored and is not part of the link's origin, and the work stays in proportion to the text's length.
3. **One link**: the same link, origin and invitation, appearing more than once, as in a quoted reply, is read once, whatever each copy's query.
   Two different links are refused (`differentLinks`), and a link with no invitation after its marker is refused (`cutOffLink`).
4. **A bare invitation**: a text with no link is read whole, every ECMAScript `\s` character removed, where nothing but invitation characters remains.
   Otherwise it is refused, as `empty` where nothing remains and as `noLink` where other text does.

Each reader words the refusal for itself, and for `noLink` says the link may have been changed in transit, as some email programs do, and points to the invitation code or the invitation file.
The CLI and the console report an invitation read from a link that the decode refuses as cut or changed in transit (`isInvitationTranscriptionFault`, see [Decoding](#decoding)) as a cut-off link, telling it apart from text with no link; the web accept route's message for such a decode already says to copy the whole link again.

**Limits**:
- Nothing searches for the invitation's end: text after a link on the same line, or on the next line with no blank line between them, is read as part of the invitation, and the checksum then refuses it.
- A demo-site link whose origin does not parse as a URL with the demo site's host is not refused: for example whitespace inside the origin (a line break, a tab or a space), a second `http://` or `https://` before `/accept#`, no scheme, or a non-web scheme with text directly before it.
- A query holding whitespace does not belong to its `/accept`. Where a later `/accept` and `#` follow inside it, that later marker is read as the link, its origin taken from the text before it, as for any `/accept#` in a text: the origin can then differ from the link's, which moves the demo-site refusal, and two copies of one link can read as different links.

**Held by**: `packages/exchange-file/test/invitationText.test.ts`; `apps/web/test/unit/web/invitationMessage.test.ts` ("the link stands alone on its line with a blank line after it, so a reader finds where it ends", "the whole message reads as the link it holds, pasted on the start page or in a console file"); `apps/cli/test/unit/invitationText.test.ts` ("the web app's whole message reads, as an argument and as an @-file").

**Why**: the marker delimits the invitation as a PEM header delimits a key, and the end is fixed by the token's alphabet and by the blank line Alcove's own message leaves after the link (`invitationMessage`, `apps/web/src/web/invitationMessage.ts`), not by trying ends against the checksum.

## Fields

The token is a JSON object with these members:

| Member | JSON type | Required | Rule |
| --- | --- | --- | --- |
| `version` | string | yes | The decimal string of a positive integer no larger than the newest version this build reads, `"3"`. A larger one of up to nine digits, the syntax the decoder reads, is refused as made by a newer Alcove, naming both versions; a longer one, any other string and any value that is not a string, a number such as `1` or `3` included, are refused by the schema. |
| `about` | object | no | The informational block; see [Version policy](#version-policy). |
| `linkageTerms` | object | yes | A linkage-terms document, validated by `InvitationLinkageTermsSchema` (`packages/linkage-terms/src/linkageTermsSchema.ts`): `LinkageTermsSchema` behind a key-folding pre-pass (below). |
| `sharedSecret` | string | yes | `SHARED_SECRET_REGEX` (`packages/connection-settings/src/connection.ts`): 43 base64url characters, the last one in `[AEIMQUYcgkosw048]`, so the string decodes to exactly 32 bytes. |
| `expires` | string | no | An ISO 8601 date-time in UTC with seconds, a `Z` suffix and any number of fractional-second digits (`z.iso.datetime()`); an offset, a time without seconds, a date alone, a lowercase `z`, or `null` is refused. |
| `connectionEndpoint` | object | no | A credential-free locator; see [Connection endpoint](#connection-endpoint). |
| `inviterRetainsFiles` | boolean | no | The inviting party's retain-mode declaration; see [Cross-field rules](#cross-field-rules). |
| `inviterSigningFingerprint` | string | no | The fingerprint of the inviting party's signing certificate, `FINGERPRINT_REGEX` (`packages/signing/src/signing.ts`): 43 base64url characters, the last one in `[AEIMQUYcgkosw048]`, so the string decodes to exactly 32 bytes; see [The inviter's signing fingerprint](#the-inviters-signing-fingerprint). |

The top-level object is strict: a member outside this table is refused as made by a newer Alcove, naming the member.
The encoder serializes only the members of this table, so a member outside it never reaches the wire from an Alcove mint.
Top-level member names are not case-folded: `linkage_terms` or `shared_secret` is an unknown member and is refused.

Inside `linkageTerms` the keys are folded from snake_case to camelCase by the bounded `camelizeKeys` walk (`packages/document-schema/src/camelizeKeys.ts`) before `LinkageTermsSchema` validates them, the same fold a configuration file's terms take.
Two keys of one object that fold to one name are refused with `KeyFoldCollisionError`.
The walk leaves a `transform.params` object with more than `MAX_PARAMS_ENTRIES` (**256**) members unrewritten, for the schema's count bound to refuse.
A key anywhere in the terms document that the schema does not read is refused as made by a newer Alcove, naming the key as the token spells it, after a schema parse that succeeds.

### Version policy

The token is versioned under the same rule as the exchange file ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#versioning-and-compatibility-policy)), with its own version table (`INVITATION_VERSION_POLICY`, `packages/exchange-file/src/invitation.ts`):

- `encodeInvitation` writes the token at the lowest version its content needs: it leaves out each member that holds the value an older decoder takes the member's absence to mean, and states as `version` the version the remaining members need, whatever `version` its caller passed.
  A token that uses no member newer than an older decoder's version is therefore one that decoder reads.
- `decodeInvitation` refuses a `version` of up to nine digits above the newest it reads before the schema, naming both versions, and refuses a declared `version` below what the token's members need, naming the member and the version it needs.
- The `about` member is the informational block: the mint time (`mintedAt`), the minting build (`mintedBy`), a `label`, a `comment`, and a form hint (`formHint`).
  A decoder of any version skips every member of it, a member it does not know included.
  Every other position is strict.

Version 1 holds every member above, the split directory pair and the webrtc `relay` of the endpoint included ([FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#split-inboundoutbound-directories), [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)), except the ones the version table lists:

| Version | Adds | The value its absence means to an older decoder |
| --- | --- | --- |
| 2 | `connectionEndpoint.relayUrl`, the [SFTP relay url](#the-sftp-relay-url) of an `sftp` endpoint | none, so a token naming one is always written at version 2 |
| 3 | `inviterSigningFingerprint`, [the inviter's signing fingerprint](#the-inviters-signing-fingerprint) | none, so a token naming one is always written at version 3 |
| 4 | the value `common_id` of `linkageTerms.linkageFields[].type` ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#common_id)) | none, so a token whose terms hold it is always written at version 4 |

A token naming neither is written at version 1, so a decoder that reads only version 1 reads it; a token naming only the SFTP relay url is written at version 2.
A decoder that reads only version 1 refuses a token naming the relay url by its version, as made by a newer Alcove; a token naming one under a declared version 1 is refused by this build naming `connectionEndpoint.relayUrl` and version 2, and by a decoder that reads only version 1 as an endpoint key outside the allowlist, naming `relayUrl`.
A decoder that reads up to version 2 likewise refuses a token naming the inviter's fingerprint by its version, telling its operator to update Alcove; a token naming it under a declared version 1 or 2 is refused by this build naming `inviterSigningFingerprint` and version 3.
A decoder that reads up to version 3 refuses a token whose terms hold `common_id` by its version, telling its operator to update Alcove.
This build reads that value under a declared earlier version too, which a decoder that reads up to version 3 refuses at the type.

### Connection endpoint

`connectionEndpoint` is discriminated by `channel`, which is one of `webrtc`, `sftp` or `filedrop`; any other value is refused.
Each channel's object is strict (`z.strictObject`): a key outside its row below is refused, not stripped, so a password, private key, API key, relay credential or host-key fingerprint cannot be added to a token that still decodes.
Endpoint keys are not case-folded, so `inbound_path` is an unknown key and refused.

| Channel | Members |
| --- | --- |
| `webrtc` | `channel`; `host` (required); `port`; `path`; `relay` |
| `sftp` | `channel`; `host` (required); `port`; `path`; `inboundPath`; `outboundPath`; `relayUrl` |
| `filedrop` | `channel`; `path`; `inboundPath`; `outboundPath` |

- `host` is a string of 1 to `MAX_ENDPOINT_HOST_LENGTH` (**256**) UTF-16 code units, the only check the schema makes.
  A `webrtc` host must also be a bare authority, with no port of its own, which every acceptor checks before it dials ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#broker-socket)).
- `port` is an integer from 1 to 65535.
  Port 0 is refused, which is stricter than the connection configuration, since an OS-assigned port is never a connect target.
- `path`, `inboundPath` and `outboundPath` are each a string of 1 to `MAX_ENDPOINT_PATH_LENGTH` (**4096**) UTF-16 code units.
  They are not checked to be absolute here: the accepting party remaps the inviter's paths, and `packages/connection-settings/src/connection.ts` checks its own final configuration.
- `relay` is the inviting party's relay locator, TURN and STUN urls, a WebSocket relay url with its exchange id, and a registrar url only (`relayLocatorSchema` in `packages/connection-settings/src/connection.ts`), with its grammar and bounds in [RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator).
- `relayUrl` is the `wss://` url of the SFTP relay in front of the `sftp` endpoint's server; see [The SFTP relay url](#the-sftp-relay-url).

`ConnectionEndpointSchema` then applies four rules to the `sftp` and `filedrop` endpoints, each at both encode and decode:

1. `inboundPath` and `outboundPath` are present together or not at all.
2. The two differ under `pathsResolveToSameDir` (`packages/connection-settings/src/pathCompare.ts`), the same function the connection configuration applies.
3. `path` and the pair are not both present.
4. A `filedrop` endpoint names a directory, `path` or the pair.
   An `sftp` endpoint may name none of the three, meaning the login home directory.

A refusal of an unknown endpoint key starts with the locator allowlist and then names the rejected keys, each fitted to `DEFAULT_MAX_DISPLAY_LENGTH` (`endpointKeyError`).
The names are partner-chosen and are composed raw, for the display boundary to escape once ([DISPLAY_ESCAPE.md](DISPLAY_ESCAPE.md#display-sanitization-escape-format)).

### Characters an endpoint may not hold

An invitation is neither made nor accepted where a host, a `path`, `inboundPath` or `outboundPath`, or a `relay` TURN or STUN url of its `connectionEndpoint` holds a character `holdsControlOrZeroWidthChar` (`packages/untrusted-text/src/nameControls.ts`) finds:

- a control or text-direction character, the class the [name-class rule](PARSED_INPUT_BOUNDS.md#linkage-terms-name-class-character-rule) refuses in the linkage terms' names;
- a zero-width character: `U+200B`, `U+200C`, `U+200D`, `U+2060` or `U+FEFF`.

`isBareSftpHost` (`packages/connection-settings/src/sftpUrl.ts`) applies the same function to an SFTP server's address wherever one is read.
`refuseUnusableInvitation` applies the rule where an invitation is opened and `encodeUsableInvitation` where one is made, beside [settings no exchange can use](#accepting).
The refusal says that the invitation cannot be used and names each setting holding such a character, quoting no value.
`decodeInvitation` does not apply it.

The `relay`'s TURN and STUN urls, `websocket` and `registrar` are trimmed at decode (`packages/connection-settings/src/connection.ts`): white space, a tab or a line break included, or `U+FEFF` at either end of one is removed, and the invitation is not refused for it.
The trimmed `websocket` and `registrar`, and `relayUrl`, which is not trimmed, are held to their own grammars, which refuse at decode any of these characters that remain.

The rule is the invitation's alone.
A configuration may name a folder holding such a character, and an exchange runs over it; only an invitation made from that configuration is refused.

**Limits**:
- A folder whose name is spelled with a joiner or a non-joiner (`U+200C`, `U+200D`), as some scripts' names are, or that holds a line break, cannot be named in an invitation.
  The inviter names another folder, or the parties agree the folder outside the invitation and each write it in their own configuration.
- `alcove exchange --invitation` over a key already stored does not apply this rule, but still decodes the invitation.
  A token whose `relayUrl`, `websocket` or `registrar` url its grammar refuses stops that run; the message can quote a `websocket` url, percent-encoded.
- The implicit marks `U+200E`, `U+200F` and `U+061C`, and other characters with no visible form such as `U+00AD`, are admitted, as they are in a name.

**Held by**: `packages/exchange-file/test/unusableInvitation.test.ts` ("is refused holding %s, on opening and where it is made", "a character in %s is stated, with any other reason after it"); `packages/exchange-file/test/invitation.test.ts` ("a zero-width character in %s is refused by that url's own rule"); `packages/exchange-file/test/unusableSettings.test.ts` ("a zero-width or text-direction character in an sftp folder"); `apps/cli/test/unit/commands/acceptUnusableInvitation.test.ts`; `apps/cli/test/unit/commands/exchangeInvitationProvisioning.test.ts` ("an invitation whose folder holds a zero-width character is refused before the key is written", "a run over the key an invitation with such a folder already provided goes on"); `apps/web/test/unit/psi/unusableInvitation.test.ts`; `apps/console/test/serverAndPage/invitationFileRoute.unit.test.ts` ("an invitation whose folder holds a zero-width character shows the CLI's refusal alone and writes nothing").

### The SFTP relay url

A browser cannot open a TCP connection, so it reaches an SFTP server through the [SFTP relay](SFTP_RELAY.md) its operator runs in front of it.
An `sftp` endpoint's `relayUrl` names that relay, beside the server's `host`, `port` and `path`, which say where the server is.
A browser party dials the relay the invitation names, and the relay connects only to the target fixed at its own start: the invitation chooses which relay the browser dials, and the relay's operator, not the url, chooses where that relay connects.

**The rule.**
One function judges every relay url, the one in the token as it is and one a person enters as [below](#a-relay-url-a-person-enters): `sftpRelayUrlRefusal` (`packages/connection-settings/src/sftpRelayUrl.ts`), which returns an `SftpRelayUrlError` naming the rule it broke in `problem`, checked in this order:

| `problem` | Refused |
| --- | --- |
| `tooLong` | more than `MAX_SFTP_RELAY_URL_LENGTH` (**1024**) UTF-16 code units |
| `delimiter` | any of `@ \ ? # %`, any ECMAScript `\s` character, and any control character (`\p{Cc}`), anywhere in the url |
| `notUrl` | text the WHATWG URL parser does not parse |
| `notWss` | a scheme other than `wss:`, `ws:` included |
| `portZero` | port 0 |
| `notCanonical` | a url that differs from the parser's `href` for it, the trailing slash of an empty path aside |

In the token the refusal is a `ZodError` issue at `connectionEndpoint.relayUrl`, with the error's message and `params.sftpRelayUrlProblem`.
The message starts with the field's name and never repeats the url, so it holds no user name or password.
A url that does not begin with `wss://`, in capital letters or not, is told to start with it.
Any other refused url is told what is wrong with it, such as `cannot have ? in it` or, for a url with an `@` whatever else it holds, `cannot have a user name, a password, or @ in it`, and only one the parser does not parse is called not valid.
Every message gives `SFTP_RELAY_URL_EXAMPLE`.

**Why those characters.**
The token's encoding is base64url over JSON, so it carries every character of the url unchanged and makes none of them dangerous on its own.
The danger is in how a url is read and dialed, the same as for the coordination server an endpoint names ([WEBRTC_TRANSPORT.md](WEBRTC_TRANSPORT.md#broker-socket)):

- `@` turns what precedes it into userinfo, so the dial reaches the host after it.
- `\` is read as `/` in a `wss:` url, so it ends the host early.
- The path ends at `#` or `?`, and the relay ignores a query.
- `%` is decoded by the dial into the character it stands for.
- Whitespace and control characters are deleted or rewritten by the parser, so the url shown and the url dialed differ.

The canonical-form rule catches every other rewrite the parser makes, such as an upper-case host, a default port, a dot segment or a mapped label separator.

#### A relay url a person enters

`readEnteredSftpRelayUrl` (the same file) reads an address a person enters: `--sftp-relay`, the configuration's `connection.sftp_relay`, and the SFTP relay fields of the web app.
It applies the rule to the text as entered, in the order above, before it changes anything.
Where the only fault is `notCanonical`, it makes the ASCII capital letters of the scheme and host lowercase, leaves out `:443`, and takes the result if the rule accepts it.
So `wss://Relay.Example.org:443/sftp` is read as `wss://relay.example.org/sftp`, which is what is stored, shown, dialed, and put in an invitation.

Every other rewrite the parser makes stays refused, because the address as entered and the one dialed could be read as different servers or paths:

| Rewrite | Example |
| --- | --- |
| a host name's other letters to ASCII or to its `xn--` form | a full-width or accented letter, a soft hyphen |
| an IP address to its usual short form | `0xC0.0.2.1`, `192.0.513`, `[2001:db8:0:0:0:0:0:1]` |
| an empty port, or zeros before one | `:`, `:0443` |
| one slash, three, or none after the scheme | `wss:/relay.example.org` |
| a `.` or `..` part, or a character the path escapes | `/a/../sftp` |

A partner's url never goes through this function: the token's `relayUrl` is held to the accepted form at decode and at mint.
Reading a configuration does not rewrite the file, and `alcove config set` writes the accepted form.
A configuration a saved web exchange has stored, or its backup holds, is held to the accepted form too.

**Who sets it, and what it can do.**

- **The partner.** The url in the token is remote partner content, judged at decode and at mint.
  A CLI inviter writes it from the configuration's `connection.sftp_relay`, or from `alcove invite --sftp-relay` in its place (`apps/cli/src/commands/invite.ts`); a browser inviter writes its own, below.
  A configuration whose `sftp_relay` breaks the rule is refused when it is read, with the rule's message starting with `sftp_relay`.
  `--sftp-relay` does not check that a browser can run the connection it names: a browser partner refuses, at decode, a server not named by a plain host.
  The hosted web app's acceptor dials it unless the person enters another for that exchange (owner rulings, 2026-12-01 and 2027-01-01); a token whose url breaks the rule is refused at decode, before any connection, as an invitation that could not be read (`invitationDecodeRefusal`, `apps/web/src/exchange/invitationDecodeRefusal.ts`).
  The CLI, which the console runs, connects to the server over TCP and does not dial it.
  An acceptance writes it into the acceptor's connection as `sftp_relay`, online only where the URL names the endpoint's server and port (`connectionFromEndpoint` and `withEndpointSftpRelay`, `apps/cli/src/invitationEndpoint.ts`), and a browser importing the file pre-fills it.
- **The inviting browser party.** The hosted web app keeps the inviter's SFTP relay url in that browser's local storage for the origin (`apps/web/src/psi/transport/sftpRelaySetting.ts`), set from the SFTP card on Review & create, and judges it at entry and again each time it is read.
  The inviter's run dials that url, and the invitation it writes names it in `relayUrl`, so the token is version 2; where the stored value cannot be read, no url is set and the invitation is not created.
- **The accepting browser party.** The accept page neither reads nor writes that stored url, since a relay leads to one server and the next partner's server is another ([SFTP_RELAY.md](SFTP_RELAY.md#the-target)).
  A url the person enters on its SFTP card replaces the invitation's and is judged at entry.
  The page holds it in memory for that invitation and its retries, and a saved exchange keeps the url its run dialed ([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-record-that-runs-over-sftp)).
  With no url from either, the run does not start.

**What the relay sees.**
The relay forwards the bytes of each connection unread, and SSH runs end to end through it.
It sees the address the browser party's connection arrives from, which behind a front is the front's ([SFTP_RELAY.md](SFTP_RELAY.md#quotas-and-keepalive)), the page's `Origin`, the SSH version strings, algorithm lists and key-exchange messages sent before the keys take effect (the ephemeral public values, the server's host key and its signature over the exchange), and the timing and size of what follows, but nothing SSH encrypts.
The SSH session authenticates the server by its host key and the party by its own credential, so it is that authentication, not the relay, that protects the data.
A relay that connects to a server other than the one the party expects presents that server's host key, not the expected one.
The protection holds only for a party that holds the server's expected host key; the invitation does not supply it.
A browser party without one types the server's fingerprint, or is shown the key the server presents through the relay, whichever relay that is, and signs in only after it says yes ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#sftp-host-key-verification), The browser SFTP path).

**Limits**:
- The url names a host the partner chose, so a browser party dials a WebSocket host chosen by remote content, as it does the coordination server a webrtc endpoint names.
- A browser party that trusts a key it did not check against one it obtained by another route signs in to whatever server the partner's relay reaches.
- The rule is a denylist of characters plus the canonical form, not an allowlist of host spellings.

**Held by**: `packages/connection-settings/test/sftpRelayUrl.test.ts`; `packages/exchange-file/test/sftpRelayConnection.test.ts`; `apps/cli/test/unit/commands/sftpRelayForms.test.ts`; `packages/exchange-file/test/invitation.test.ts` ("decodeInvitation refuses a relay url as %s: %s", "encodeInvitation refuses a relay url not in the accepted form", "a token declaring version 1 beside a relay url is refused naming the field"); `apps/web/test/unit/psi/sftpRelaySetting.test.ts`; `apps/web/test/browser/exchange.test.ts` ("names the party's relay in the invitation, runs here, and takes a refused password again on the same invitation"); `apps/web/test/browser/browserSftpExchange.test.ts` ("the browser invites by password, naming its relay, and the CLI accepts"); `apps/cli/test/unit/commands/accept.test.ts` ("validateAccept: offline seeds a connection that names the relay as sftp_relay", "handler: the configuration an acceptance writes names the relay as sftp_relay, and loads"); `apps/cli/test/unit/commands/inviteSftpRelay.test.ts`; `apps/web/test/unit/psi/acceptInvitation.test.ts` ("refuses an invitation naming an SFTP relay url outside the accepted form before any connection, as unreadable: %s"); `apps/web/test/browser/acceptHostedSftp.test.ts` ("checks the key through the invitation's relay, keeps it on yes, and a retry on the loaded page uses it", "a relay entered here is dialed, a retry keeps it, and it is neither stored nor used for the next invitation", "$kept this browser keeps for its own invitations changes nothing here"); `apps/web/test/browser/oneOffSftpSignIn.test.ts` ("an accepted exchange is saved with the relay its run dialed, $named"); `apps/web/test/browser/hostedSftpScreenExchange.test.ts`.

### The inviter's signing fingerprint

`inviterSigningFingerprint` is the fingerprint of the certificate the inviting party signs its exchanges with, as `computeCertificateFingerprint` computes it ([SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#signing-identity-and-certificate-pinning)).
The acceptance pins it as the partner's fingerprint, so the accepting party's signed exchanges refuse any other certificate from the inviter from the first run on, instead of pinning whichever certificate the first run presents.

`alcove invite` states it when it mints from a configuration whose `signing` block has `mode: certificate`, after loading the identity at `identity_file`, or at the default location when none is named, as `alcove exchange` loads it: a missing, malformed or unreadable file, or one bound to a name other than `linkage_terms.identity`, is refused before the mint.
A configuration with no `signing` block or with another mode mints a token without it, as do the invitations that write a new configuration (an online `alcove invite`, and one whose terms are inferred from the input).
The web application states it for an exchange that signs with a browser signing identity: an invitation from the invite screen, and a re-invite from a saved exchange, state the fingerprint of the identity the exchange signs with.
The console's invitations are minted by `alcove invite`, over a configuration naming the receipts card's identity file.

`alcove accept` writes the value as `signing.partner_fingerprint`, replacing a pin the configuration already holds; a configuration with no `signing` block takes `mode: none` beside it, so the pin is in place when the operator turns signing on.
Where the configuration already pins a different fingerprint, the acceptance names both, the one on file and the token's, as the last lines before its confirmation question; under `--consent-to-terms` it logs them with the terms.
A token without the member leaves a pin on file unchanged.
A web application acceptance that signs passes the value to its run as the partner's pin, and an exchange saved from that run keeps the fingerprint the run verified; a token without the member leaves the run to pin at first contact.
A console acceptance keeps the pin `alcove accept` wrote: the console takes no partner fingerprint from the browser.
`alcove exchange --invitation` pins the value on the run that writes the key, through the write `alcove accept` makes (`persistAcceptedPartnerFingerprint`), just before the key file is written, and holds that run to it (`invitationPartnerPin` in `apps/cli/src/invitationProvisioning.ts`).
A run on the inviting side pins nothing, and neither does a token stating the fingerprint of the run's own signing identity, whatever the side.
A different pin on file is refused naming both, not replaced.
Where the configuration cannot be written, a `mode: certificate` run is refused stating the token's fingerprint, and a run under another mode records nothing and logs the `alcove config set signing.partner_fingerprint=FINGERPRINT` command that records it.

**Limits**:
- The fingerprint is as trustworthy as the channel that carried the token: nothing in the token is authenticated ([Accepting](#accepting)), and whoever can rewrite the token in transit can also replace `sharedSecret`.
- An inviter that replaces its signing identity after the invitation is accepted is refused by the acceptor's next signed exchange; the remedy is a new invitation, whose acceptance replaces the pin, or the new fingerprint written into `signing.partner_fingerprint` by hand.
- On an `sftp` or `filedrop` configuration, which states no side, an `alcove exchange --invitation` inviter whose own invitation states a fingerprint other than that of the signing identity the run loads is taken for the accepting side. That covers an identity replaced since the invitation was made, and any identity under a `signing.mode` other than `certificate`, where the run loads none. The run pins that fingerprint, so its first signed run refuses the partner's certificate until the pin is corrected with `alcove config set signing.partner_fingerprint=FINGERPRINT`. Where its own terms differ when read from the accepting side, it is refused instead by the terms check, whose remedy addresses a partner. An inviter whose key file or key store already holds the invitation's key meets neither, since that run reads nothing from the invitation.

**Held by**: `packages/exchange-file/test/invitation.test.ts` ("a token naming the inviter fingerprint round-trips at version 3", "a build reading up to version 2 refuses a token naming the inviter fingerprint, as made by a newer Alcove", "a token declaring version %s beside the inviter fingerprint is refused naming the field"); `apps/cli/test/unit/commands/inviteSigningFingerprint.test.ts`; `apps/cli/test/unit/commands/accept.test.ts` ("handler: an invitation stating the inviter's signing fingerprint pins it", "handler: the confirmation names the pin an acceptance replaces"); `apps/cli/test/integration/backendAgnostic/invitationSigningPin.test.ts`; `apps/cli/test/unit/commands/exchangeInvitationProvisioning.test.ts`; `apps/web/test/unit/psi/acceptInvitation.test.ts` ("admits an invitation stating the inviter's signing fingerprint on either build"); `apps/web/test/unit/psi/invitation.test.ts` ("states the fingerprint of the identity the run signs with, at the version that field takes"); `apps/web/test/unit/psi/managedReinvite.test.ts` ("states the fingerprint of the identity the exchange signs with"); `apps/web/test/unit/psi/browserSigning.test.ts` ("acceptedInvitationPin"); `apps/console/test/unit/jobs/webrtcWorkingFolderLifecycle.unit.test.ts` ("a signed acceptance sets the mode and identity file one setting each, so the pin alcove accept wrote is kept"); `apps/web/test/interop/cliWebSignedReceipt.test.ts`; `apps/console/test/serverAndPage/interop/consoleInviteParity.test.ts` ("signing a receipt states the fingerprint of the receipts card's identity").

### Cross-field rules

`InvitationTokenSchema` refuses two pairings at both encode and decode, each reported on `inviterRetainsFiles`:

- `inviterRetainsFiles: true` beside a `webrtc` endpoint.
- `inviterRetainsFiles: false` beside an endpoint with the split pair, which `endpointRequiresRetainedFiles` reports as requiring retain mode.

The mint applies a third rule that decode does not: `MintedInvitationTokenSchema` refuses a split-pair endpoint unless `inviterRetainsFiles` is `true`.
A token from another implementation that omits the declaration beside a split pair still decodes.
What the declaration means, and why the third rule binds the mint only, is in [FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#retain-mode-declaration-on-the-token).

## Size bounds

The encoded bound is the one that limits every field at decode.
The checksum is no barrier to a crafted payload, so the per-field bounds below it are defense in depth.

| Bound | Value | Applied by |
| --- | --- | --- |
| `MAX_ENCODED_INVITATION_LENGTH` | **65,536** characters | `decodeInvitation`, before any other work; `encodeInvitation`, on its own output |
| `MAX_RAW_INVITATION_LENGTH` | **131,072** characters | `readInvitationText`, which refuses a longer text unscanned; `stripInvitationWhitespace`, which leaves one unchanged |
| `MAX_ENDPOINT_HOST_LENGTH` | **256** UTF-16 code units | the `host` of a `webrtc` or `sftp` endpoint |
| `MAX_ENDPOINT_PATH_LENGTH` | **4096** UTF-16 code units | each endpoint path |
| `MAX_RELAY_LOCATOR_URLS`, `MAX_RELAY_LOCATOR_URL_LENGTH` | **8** urls per list, **1024** code units per url | the webrtc `relay` ([RELAY_CREDENTIALS.md](RELAY_CREDENTIALS.md#the-invitations-relay-locator)) |
| `MAX_SFTP_RELAY_URL_LENGTH` | **1024** UTF-16 code units | the `relayUrl` of an `sftp` endpoint ([The SFTP relay url](#the-sftp-relay-url)) |
| `parseBoundedJson` structure bounds | per object, per array, nesting depth | the decoded JSON, before `JSON.parse` ([PARSED_INPUT_BOUNDS.md](PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds)) |
| `camelizeKeys` bounds | nesting depth and total node count | the `linkageTerms` fold ([PARSED_INPUT_BOUNDS.md](PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds)) |

`sharedSecret` and `inviterSigningFingerprint` take no bound of their own: each regex admits exactly 43 characters.
The linkage-terms document's own count, length, regex and parameter bounds apply to `linkageTerms` as they do to any terms document; they are in the documents named in the introduction.
The string bounds count UTF-16 code units through `maxCodeUnits` (`packages/document-schema/src/maxCodeUnits.ts`).

## Minting

`encodeInvitation` mints a token in this order:

1. Keep only the token's members the schema names, leave out each that holds the value an older decoder assumes for its absence, and set `version` to the lowest version the rest need ([Version policy](#version-policy)).
   Validate the result against `MintedInvitationTokenSchema`, throwing `ZodError` on a failure, and keep the parse result.
2. Refuse an `expires` that is not in the future, with `UsageError`.
3. Encode the parse result as in [Encoding](#encoding).
4. Refuse an encoded string longer than `MAX_ENCODED_INVITATION_LENGTH`, with a `UsageError` naming the length and the remedy, so that an invitation the partner could not decode is never handed over.
   Fields that are each within bounds can exceed it together, a long `exclude` list among them.

Alcove's inviters compute `expires` with `invitationExpires`: the moment the invitation is encoded plus the lifetime, as `Date.prototype.toISOString` writes it (millisecond precision, `Z`).
An online `alcove invite` sets it once any server it starts is up ([SFTP_CONNECTION.md](SFTP_CONNECTION.md#server-provisioning-endpoint-call)); it encodes the invitation once before that too, to refuse one no partner could use, and discards it.
The lifetime is `INVITATION_LIFETIME_SECONDS` (**3600**, one hour) unless the inviter sets one (`--expires-in`, or on an online `alcove invite` without it `--accept-timeout`), and `assertInvitationLifetimeSeconds` refuses a lifetime that is not a finite positive number of seconds or exceeds `MAX_INVITATION_LIFETIME_SECONDS` (**31,536,000**, 365 days).
An online `alcove invite` waits for its partner for the time left until `expires` when the wait starts, and for at most `MAX_TIMEOUT_SECONDS` (**2,147,483**, about 24.8 days); a shorter `--accept-timeout` ends the wait sooner, with `expires` unchanged where `--expires-in` is given.
The transport counts that wait from its own connection, so it can run past `expires` by the time connecting takes; the handshake refuses a partner who arrives then ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#expires-enforcement-and-the-expiring-soon-advisory)).
The lifetime ceiling binds Alcove's inviters only: `encodeInvitation` checks that `expires` is in the future and nothing more, and `decodeInvitation` does not check the lifetime.

Alcove's inviters encode through `encodeUsableInvitation` (`packages/exchange-file/src/unusableInvitation.ts`), which first refuses a token the partner's Alcove would refuse for [a setting no exchange can use](#accepting) or [a character its connection endpoint may not hold](#characters-an-endpoint-may-not-hold), so that no such invitation is made.

Limit: replacing or discarding an invitation from the inviter's screen stops its link connecting at once, with no confirmation step, as the screen says before the click.
A partner already holding the old link is not told: their app keeps trying to connect until its wait for the inviter runs out, ten minutes by default (`--peer-timeout` sets it on the CLI), and then reports only that the inviter did not connect.
The web app's advice is then to have the inviter open their invitation page or start their command again and wait on the same invitation; the CLI's is to check that the inviter has started their side and run again.
Both say to ask for a new invitation if the inviter's online `alcove invite` has stopped or the inviter no longer has their page, since the accepting side cannot tell which of the two the inviter uses.

## Decoding

`decodeInvitation` refuses a token at the first check it fails, in this order.
Each of the first five throws `InvitationDecodeError` with a fixed message containing no byte of the input, and names the check in its `failure` field.

1. **Length** (`tooLong`): a string longer than `MAX_ENCODED_INVITATION_LENGTH` is refused before anything else reads it.
2. **Too short** (`tooShort`): a string of 6 characters or fewer has no body.
3. **Body encoding** (`notBase64Url`): the body is decoded by `fromBase64Url` (`packages/crypto-primitives/src/crypto.ts`), which refuses a length that leaves a remainder of 1 when divided by 4 and any character outside `A-Z`, `a-z`, `0-9`, `-` and `_`, apart from up to two trailing `=`.
4. **Checksum** (`checksumMismatch`): the first 4 bytes of the SHA-256 digest of the decoded body bytes, base64url-encoded, are compared with the last 6 characters as strings.
5. **JSON** (`notJson`): the bytes are parsed by `parseBoundedJson` (`packages/untrusted-text/src/boundedJson.ts`), which checks the structure bounds over the bytes, decodes them as UTF-8 with invalid sequences refused, and then calls `JSON.parse`.
   A structure over a bound, invalid UTF-8 and malformed JSON are all reported as `notJson`.
6. **Version**: a string `version` of up to nine digits above the newest this build reads is refused with `ZodError`, naming both versions; a longer one, and any `version` that is not a string, fail the schema step below and are refused as unreadable.
7. **Schema**: the parsed value is validated against `InvitationTokenSchema`, which throws `ZodError` on a failure.
   The `linkageTerms` fold runs inside that validation and throws its own errors through it: `NestingDepthExceededError`, `NodeCountExceededError` and `KeyFoldCollisionError`, each a `UsageError`.
   A schema that accepts the token is followed by the refusal of each key of the terms the schema did not read, and of a declared `version` below what the members need, each with `ZodError`.

The `failure` values divide into two groups by what the receiving party can do (`InvitationDecodeFailure`).
`tooShort`, `notBase64Url` and `checksumMismatch` mean the string was cut or changed in transit, so a fresh copy of the same invitation may decode.
`tooLong` and `notJson` mean an intact string this build does not read, so only a new invitation helps.
A schema failure, including the `linkageTerms` fold errors (`NestingDepthExceededError`, `NodeCountExceededError`, `KeyFoldCollisionError`), is also an intact string this build does not read, so it takes the second group's remedy.
A format version newer than this build reads is the one exception, since updating Alcove opens the invitation (`isNewerInvitationVersionError`, `INVITATION_NEWER_REMEDY`).
The web accept route chooses its message by that division (`invitationDecodeRefusal` in `apps/web/src/exchange/invitationDecodeRefusal.ts`).

`decodeInvitation` does not check `expires` against the clock: a token past its expiry decodes, and the expiry check below is a separate step.

**Limits**:
- The body encoding is not unique.
  `fromBase64Url` accepts trailing `=` padding and passes the body to `atob`, which ignores the unused low bits of the last character, so more than one string decodes to the same bytes and the same token.
  The checksum covers the decoded bytes, not the string.
- A JSON object with a repeated member name decodes with the last value, as `JSON.parse` reads it; the repetition is not refused.
- A leading UTF-8 byte order mark is removed by the UTF-8 decode and the token decodes.
- The checksum comparison is an ordinary string comparison; it guards no secret.

**Held by**: `packages/exchange-file/test/invitation.test.ts`, among them "each pre-schema decode failure names its kind on the error", "rejects an encoded string longer than the maximum, before parsing", "admits an encoded string at exactly the maximum length", "decodeInvitation swallows the JSON.parse error, never relaying partner bytes", "decodeInvitation accepts snake_case structural linkage-terms keys, like the config path", "strips an unknown top-level field rather than embedding it", and the endpoint cases "decodeInvitation rejects a $channel endpoint holding $field"; `packages/consent/test/invitationRelay.test.ts` for the relay locator.

**Why**: the checksum exists so that a hand-copied or wrapped token that lost a character fails with a transcription message rather than a schema error.
The length bound is checked first because nothing else in the token bounds what a crafted string costs to decode.
The fixed messages keep partner bytes out of the decode refusals; how a schema refusal's partner-chosen parts reach a display is in [DISPLAY_REDACTION.md](DISPLAY_REDACTION.md#message-display-budgets).

## Accepting

Decoding establishes only that the string is a well-formed token.
The accepting paths apply these further checks after the decode, before anything is written or any connection to the partner is made, each on the paths named with it.
`alcove exchange --invitation` opens the key store before the decode, so a configuration with a Vault `key_store` has signed in to the operator's own Vault before any of these refusals ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#exchange---invitation-fail-closed-ordering)).

**Expiry.**
`isInvitationExpired(expires, now)` refuses a token whose `expires` is at or before `now`: a token whose `expires` equals `now` is expired.
An `expires` that does not parse, or a `now` that does not, is treated as expired.
A token with no `expires` does not expire.
The CLI applies it in `decodeAndValidateInvitation` (`apps/cli/src/invitationDecode.ts`), the one decode `alcove accept` and `alcove exchange --invitation` share, and the web application in `prepareAcceptedInvitation` (`apps/web/src/psi/acceptInvitation.ts`).

**Settings no exchange can use.**
`refuseUnusableInvitation` (`packages/exchange-file/src/unusableInvitation.ts`) refuses a token holding any of these:

- a connection setting `unusableSettings` refuses in an `alcove.yaml` ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#settings-no-run-can-use)): the SFTP host, the coordination server's host or path, a shared folder, or the url of a TURN or STUN server;
- one of those settings holding [a character an endpoint may not hold](#characters-an-endpoint-may-not-hold), which is the reason the refusal gives for that setting even where the rule above refuses it too;
- a transform step of the linkage keys that the same rule refuses in a `standardization` step: a `parse_date` format that reads or writes no date, a parameter the function does not take, a `substring` that reads nothing from any value, or a step that cannot be built.

The refusal names each setting in words, a step by the position of its linkage key, and says to ask the partner for a new invitation.
It first names every setting refused for a character, saying that the invitation cannot be used, then the settings no exchange can use, up to three and then their number.
On opening, it holds no text of the token.
Where an invitation is made, a setting a transform step's function does not take, which a run ignores, is also named, up to three for a step and then their number, each cut to 40 characters as displayed.
A name starting with a capital is shown as loaded, any other in snake case. So `fillChar` shows as `fill_char`, and `_fill` as `Fill`.
Where such settings are all that is refused, the next step is the app's own: `alcove invite` says to delete each from `linkage_terms` in its own `alcove.yaml`, then invite again, and that a partner with an `alcove.yaml` for the exchange deletes the same there; `alcove accept` and `alcove exchange --invitation` say to ask the partner to delete each and invite again, and to delete it from their own `alcove.yaml` too; the web application, opening an invitation, says to ask the partner to set up a new exchange.
The CLI applies it with the expiry check, and the web application in `prepareAcceptedInvitation` and where a saved exchange takes a new invitation from the partner (`apps/web/src/psi/managed/managedReinviteAcceptDriver.ts`).
`alcove exchange --invitation` applies it only where it writes the key, so a run over a key an earlier invitation provided is not refused for it.
`decodeInvitation` does not apply it, and neither does a run of an exchange two parties already set up.
An exchange whose agreed terms hold such a step, for example one with a parameter its function ignores, keeps running, but no new invitation is made for it, so a lost or expired secret is not replaced while the step is there.
On the command line, both parties delete an ignored setting from their own `alcove.yaml`, and the inviting party invites again; `alcove accept` over a configuration that differs from the invitation only in such settings says to delete them, then names them, each with its linkage key, the first three and then their number.
An exchange saved in the web application is set up again, as is one whose step cannot be corrected.

Not refused by it: a relative shared folder, which the accepting party replaces with its own path for the folder.

**Endpoint.**
The web application refuses a token with no `connectionEndpoint`, and one whose channel this build cannot drive (`endpointDrivableHere`): `webrtc` and `sftp` on every build, `filedrop` on a console build only.
The CLI drives all three channels and accepts a token with no endpoint.
The CLI seeds its connection from an `sftp` endpoint's host, port and directories, and writes its `relayUrl` as `sftp_relay`, which it does not dial (`connectionFromEndpoint` in `apps/cli/src/invitationEndpoint.ts`); the console reads the endpoint's host, port and path, not its `relayUrl`.
The full rule is in [EXCHANGE_FILE.md](EXCHANGE_FILE.md#channel-binding-semantics).

**Terms.**
The accepting party's terms are derived from the inviter's by `deriveAcceptedLinkageTerms` (`packages/standardization/src/acceptedLinkageTerms.ts`), which refuses `psi-c` terms outside the count-only shape (`assertCountOnlyTermsShape`), a `deduplicate` under a strategy that matches no deduplicating cardinality (`assertDeduplicateImplemented`), and an element transform that does not compile (`assertTransformsCompile`).
`alcove accept` derives the terms through it before its confirmation prompt.
The hosted web application derives them through it in `prepareAcceptedInvitation` before its consent screen, and again for the run through `acceptorExchangeDataSpec`.
Terms whose derived document is not valid (`AcceptedTermsShapeError`) are not refused there but at its review step, through `acceptorDeduplicateRefusal`.
`alcove accept`, ahead of a run, and the hosted web application in `prepareAcceptedInvitation` also refuse, through `adoptedTermsRefusals` (`packages/exchange/src/linkageTermsNegotiation.ts`), terms that leave neither party expecting a result or whose legal agreement has expired.
An acceptance that only writes files, the console's included, writes them and warns of such terms, which a terms update from the partner can still correct.
`alcove exchange`, and `alcove invite` making an invitation from a configuration, refuse one whose own terms are such before they contact any host, a key store included (`refuseOwnTermsEveryRunRefuses` in `apps/cli/src/refusedRuns.ts`), and the web application makes no new invitation from a saved exchange whose terms are (`composeManagedReinvite` in `apps/web/src/psi/managed/managedReinvite.ts`).
`alcove exchange --invitation` writes no terms from the token.
Where it writes the key, it applies the expiry check and compares the token's terms with the configuration's through `termsDifferencesTheRunRefuses` (`apps/cli/src/keptConfigurationTake.ts`), with the configuration's `payload.send` stated from its `metadata` as the run states it (`refuseInvitationTermsMismatch` in `apps/cli/src/invitationProvisioning.ts`).
It compares from the side a `webrtc` configuration's `connection.role` states, else from the side the token's signing fingerprint shows (`invitationSeat`); where neither shows one, as for an `sftp` or `filedrop` configuration and a token with no fingerprint, it takes terms matching from either side, and `exchangeTerms` (`packages/exchange/src/protocolSetup.ts`) still compares the two parties' terms after the key exchange.
A run over the key that token already provided takes nothing from it but the comparison ([EXCHANGE_FILE.md](EXCHANGE_FILE.md#exchange---invitation-fail-closed-ordering)).

**Limits**:
- Nothing in the token is authenticated.
  The key exchange authenticates whoever has `sharedSecret`, and the linkage terms are exchanged and compared again after it ([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)); before then, the terms and the endpoint are whatever the string's author wrote.
- Expiry is judged by the accepting party's own clock, with no allowance for skew between the two parties' clocks.

**Depends on**: the token reaching the partner over a channel the two parties trust, since anyone who reads it has the setup secret ([SECURITY_DESIGN.md](../SECURITY_DESIGN.md#invitation-contents-and-confidentiality)).

**Held by**: `packages/exchange-file/test/invitation.test.ts` ("isInvitationExpired: equal to now fails closed (expired at the boundary)", "isInvitationExpired: an unparseable expires fails closed (rejected)", "decodeInvitation succeeds on a token with a past expires"); `apps/cli/test/unit/commands/accept.test.ts` ("an expired invitation is rejected, naming the expiry time", "a web app accept link decodes to the token its fragment holds", "a hard-wrapped invitation paste decodes at the command level"); `apps/cli/test/unit/commands/exchangeInvitationProvisioning.test.ts` ("terms the run would refuse are refused before connecting, and nothing is written"); `apps/web/test/unit/psi/acceptInvitation.test.ts` ("rejects an expired invitation (before any connect)", "rejects an invitation with no connection endpoint", "rejects an element transform that cannot compile, before the consent screen"); `packages/exchange-file/test/unusableInvitation.test.ts`; `apps/cli/test/unit/commands/acceptUnusableInvitation.test.ts`; `apps/web/test/unit/psi/unusableInvitation.test.ts`.
