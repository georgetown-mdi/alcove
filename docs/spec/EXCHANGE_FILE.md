---
title: "Exchange File Artifact"
---

# Exchange file artifact

This document specifies the downloadable **exchange file**: the `alcove.yaml`
a party composes in the web application and hands to the CLI. It covers what the
artifact is (the shared CLI config schema, not a parallel format) and the
mint-layer guarantees layered on top of it. It also covers the versioning and
compatibility policy between a continuously-deployed web app and a pinned CLI,
how the agreed terms hold each party's payload columns and the run-time gates
that enforce them, the channel-binding semantics an accepting tool must honor, and the
path the shared secret takes (never the file), and the terms update that
changes an established partnership's terms without it. It is the implementation-level
complement to the
field-level [exchange reference](../EXCHANGE_REFERENCE.md), which an operator
opens to author or read an `alcove.yaml`, and to the **Provisioning the key file
from an invitation** material under that document's
[Authentication](../EXCHANGE_REFERENCE.md#authentication) section; this document
covers how the artifact is constructed and what it does and does not promise. It
does not cover the field-level meaning of any config field (see
[EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md)), the invitation token's
wire format and connection-endpoint sub-schemas (see
[INVITATION_TOKEN.md](INVITATION_TOKEN.md)), or the
owner-only write discipline the key file it provisions is written under (see
[CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md)). Intended readers are security
auditors and implementors.

## The artifact is the CLI config schema

A minted exchange file is an ordinary `alcove.yaml`. There is no web-specific
format, no parallel schema, and no field a CLI-authored config could not also
hold. The web mint layer (`mintExchangeFile` in
`packages/exchange-file/src/exchangeFile.ts`) expands the credential-free locator
into a connection block and serializes the parse result -- not the
pre-validation input -- through the same `snakeizeKeys` + YAML `stringify`
discipline `serializeExchangeDocument`
(`packages/exchange-file/src/exchangeDocument.ts`) applies, the function the
CLI's `saveConfig` (`apps/cli/src/config.ts`) calls to write its output.

Assembly and validation are one function below the mint, `assembleExchangeSpec`
in the same module: it builds the exchange from the camelCase parts, attaching
each optional key only where the caller supplied a value, and returns what
`ExchangeSpecSchema` (`packages/exchange-file/src/exchangeSpec.ts`) -- the schema
both applications share -- parsed rather than what it was handed. That single
assembly rule, and not the mint, is what more than one artifact rests on: the
web app's managed-record composer (`apps/web/src/psi/managed/managedRecordBuild.ts`)
assembles the exchange document it persists through the same function. So the
downloadable file and the browser-persisted record cannot become two shapes of
one exchange, and the guarantees below hold for both. The output is `snake_case` on disk, the
convention every hand-authored config follows, and the CLI's `loadConfig`
(`apps/cli/src/config/exchangeConfig.ts`) reads it through `parseExchangeSpec`
(which `camelizeKeys` then re-validates through the identical schema) with no
web-aware step.

Serializing the parse result rather than the assembled input is a structural
guarantee, not a convention: only the schema's own fields reach the YAML, so a
caller that bypassed the TypeScript types could not smuggle an extra top-level
field into a minted file. A validation failure throws a `ZodError` on the
minting side, so a malformed exchange never becomes a downloadable file that the
CLI would later reject.

### Mint-layer guarantees

The schema is the shared contract; the mint layer adds three guarantees a
hand-authored config is not obligated to meet. They are guarantees about what a
minted file cannot contain; how its terms hold each party's payload columns, and
what enforces them, is in [Payload-disclosure consent](#payload-disclosure-consent)
below.

- **No `authentication` block.** The mint layer never assembles the top-level
  `authentication` block at all. The schema makes that block optional and gives
  it three fields: `shared_secret` and `expires`, both key-file-injected at
  runtime, and the operator-policy `token_max_age_days`, which an operator sets
  in `alcove.yaml` and no mint path has a value for. So a minted file that omits
  the block has no secret and no place to put one, and leaves the max-age
  policy to whoever runs it. This mirrors `serializeExchangeDocument`
  (`packages/exchange-file/src/exchangeDocument.ts`), which strips
  `shared_secret` and `expires` from any `authentication` block a caller
  leaves populated -- and leaves `token_max_age_days` standing, the same as
  when `saveConfig` (`apps/cli/src/config.ts`) calls it to write its output;
  the mint layer reaches the same end by never building the block.
- **No credential field is representable.** The mint layer's input connection is
  a credential-free type (`ExchangeFileConnection`: `SftpExchangeFileConnection`
  or `FiledropExchangeLocator`). By construction these types have no `password`,
  `privateKey`, `privateKeyPassphrase`, or `keyboardInteractive` field, and the
  mint copies only the fields they do have, so a credential cannot reach a minted
  file even by mistake. WebRTC is
  outside this type: a WebRTC exchange is coordinated live, not from
  a downloaded file, so the mint layer covers only the file-sync channels
  (`sftp`, `filedrop`).
- **The SFTP placeholder username.** Where the composing party gave no
  `username`, a minted SFTP connection has the shared placeholder constant
  `PLACEHOLDER_SSH_USERNAME` = `REPLACE_WITH_SSH_USERNAME`
  (`packages/exchange-file/src/endpointProducer.ts`). The placeholder is
  not a valid credential: `alcove exchange` refuses a configuration that still
  holds any `REPLACE_WITH_` value before it connects, naming the field. For
  the username, whether the file or `--server-username` holds the placeholder,
  the refusal names the SFTP username instead. The same
  constant is used by the CLI's `connectionFromEndpoint` and by the template
  `alcove init` writes, so the "fill this in" marker, and the refusal, are
  identical wherever a config was minted.

A `username` and the server's `host_key_fingerprint` that the composing party
gave are written to the file, the username without the spaces around it, and are not in the invitation, whose
endpoint is made from the locator (`SftpExchangeLocator`), which has neither
field.

## Local paths the file names

A relative path written in the configuration file is read from the folder holding that file, not from the directory the process runs in. The rule lives in `@alcove/cli-contract/config-paths` (`packages/cli-contract/src/configPaths.ts`), which the CLI's load (`resolveConfigFilePaths`, `packages/party-files/src/configFilePaths.ts`) and the console's checks of the same paths share. The operator's summary of it is **Paths** under [Configuration](../CLI.md#configuration).

### The settings that name a path

- **An `@path` reference.** A value of `@` followed by a path is read from the file that path names; an `@` with no path after it is refused ([Settings no run can use](#settings-no-run-can-use)). The settings that take one are `connection.server.password`, `private_key`, `private_key_passphrase`, and each `host_key_fingerprint` entry; `connection.server.provision.auth.bearer` and `password`; each `connection.turn` entry's `credential` or `api_token`; each string value in `connection.provider_options`; and `key_store.auth.service_account_token`.
- **`signing.identity_file`.** A path with no `@`.
- **No other setting.** A free-text value that begins with `@`, such as `linkage_terms.identity`, is a literal.

### Paths that are not file settings

- **The input file, the results folder, and the log file.** No setting names them. They are command-line arguments and resolve against the working directory, as `--identity-file` and an `@path` flag value do.
- **The key file.** No setting names it. Without `--key-file`, it is `.alcove.key` in the folder holding the configuration file named by `--config-file`, or in the working directory where no configuration file is named, or the `alcove.key` in that folder where there is no `.alcove.key`; a typed `--key-file` resolves against the working directory. A configuration with a `key_store` keeps its key there and reads no key file. A stated limit: to compare it with an `alcove.key`, the command opens a `.alcove.key` it takes by default once before it reads it, whether or not an `alcove.key` is there, so a named pipe at that path whose writer writes once can be used up by that open, and the command then waits for another writer and says nothing; a key file named with `--key-file` is not opened that way.
- **The default key file of an earlier release.** Earlier releases read and wrote the default key file in the working directory. Where `--config-file` names a configuration in another folder, no `--key-file` is given, and the working directory holds a `.alcove.key` that is not the key file beside the configuration, the command uses the one beside the configuration and warns once, naming both. If you meant the working directory's key file, name it with `--key-file`. Where the configuration's folder holds no key file and the working directory does, a command that reads the key file says so before it refuses, naming the working directory's file.
- **A file-drop folder.** `path`, `inbound_path`, and `outbound_path` of a `filedrop` connection are absolute paths, and the schema refuses a relative one.

### How a written path resolves

- **The folder.** The folder holding the configuration file as `--config-file` names it, a link to the file not followed. A relative `--config-file` is first made absolute against the working directory.
- **A relative path.** It is joined to that folder as text, and the system resolves each `..` as it opens the file, so `../shared/pw` in `/home/op/configs/alcove.yaml` is the path `/home/op/configs/../shared/pw`. Where a link comes before the `..`, the system follows the link first, as it does for any path you type. An error about such a file names the setting, the path as written, and the joined path tried.
- **A file in a folder the operator named.** Off Windows, the CLI and `@alcove/cli-contract` add a file's name to such a folder without applying a `..` in it to the text (`pathInFolder`), so the file written, checked and reported is the one in the folder the system finds: a result or exchange record in `OUTPUT_FOLDER`, a message in a shared folder, or the signing key beside a configuration. With `out` a link, `out/..` is the folder above the one `out` leads to, and the shared-folder warnings and the paths Alcove prints refer to that folder. Windows applies the `..` to the text first.
- **A `~` path.** A leading `~` or `~/` expands to the home directory, and `~\` does on Windows. `~user` is not resolved. A `..` after it is left for the system to resolve, on the command line as in `alcove.yaml`, so `~/lnk/../id.json` names one file wherever it is written. An absolute path is used as written.
- **A setting the command does not read.** It is left as written and not checked, such as an SFTP credential a `--server-*` flag replaces for the run, an `@path` in the `auth` of a `server.provision` block with `mode: create`, or `signing.identity_file` where the mode signs with none.
- **A working-directory conflict.** Earlier releases resolved the file's relative paths against the working directory. Where a relative path in the configuration names a file from the working directory and a different file, or none, from the configuration's folder, the command reads the path from the configuration's folder and warns once, before it writes anything. The warning names the setting, the path as written, the file the command reads, and the file earlier releases read. If you meant the working directory's file, write its path in that setting. A path that names one file from both, through a link or the same folder, draws no warning, and neither does a setting the command does not read, such as `signing.identity_file` under `alcove relay check`.

### Where a leading `~` is expanded

Which paths are expanded:

- The path inside an `@`-file reference, wherever one is resolved.
- `--config-file` and `--key-file`, on every command; surrounding whitespace is removed, and a value left empty is a usage error (exit 64).
- On `alcove exchange`, the input and output paths and `signing.identity_file`.
- On `alcove signing fingerprint`, `--identity-file`; on `alcove record verify`, `RECORD`, `--keys`, `--signed-record`, `--identity-file`, and `signing.identity_file`.
- Not the quick exchange's positionals, and no positional path on `alcove invite` or `alcove accept`: there a `~/` path is taken literally and creates a directory named `~`, so pass an absolute path.

### Forms refused

A path whose leading form cannot name the file it means is refused at load with a usage error (exit 64), naming the setting, the path as written, and the configuration's folder. `alcove exchange` refuses it as it loads the configuration, before it connects to the server or your partner and before it writes anything (a configuration with a `key_store` signs in to the store first).

- **Off Windows,** and so in a container. A path beginning with a drive letter: `C:\x`, `C:/x`, and `C:x`. Write `./C:x` for a file of that name beside the configuration.
- **On Windows.** A drive-relative path such as `C:x`, which names a file from the current folder of a drive, and a path with one leading separator such as `/x` or `\x`, which names a file from the root of the current drive. Neither depends on the configuration's folder. `C:\x` and `\\server\share` are absolute and used as written.

### What a writer saves

A command that writes a path given on the command line into the file -- `config set`, a `--save` run, `invite`, `accept` -- saves (`pathToSave`, `packages/cli-contract/src/configPaths.ts`) the text that names the same file when read from the file's folder. A `..` in the path is kept.

- Whether a file lies inside the folder is decided by where the system finds it, not by the text. Where a link leads out of the folder, the file is outside it, and so is a path the system cannot open, such as one with a `..` after a folder that is not there.
- A file inside the configuration's folder is saved relative to it: as typed when the command runs in that folder, and otherwise as the part of your path below the folder (`../cfg/a/b/../c` for a configuration in `../cfg` is saved as `a/b/../c`). Either way, a path whose first name would read as a Windows drive is saved with `./` in front, such as `./C:id.json` for a file named `C:id.json`, typed as `C:id.json` or from outside the folder.
- A path typed in the configuration's folder that goes up out of it and back in, such as `../cfg/id.json` typed in `cfg`, is saved as typed, and the command warns, naming the setting and the saved path: the path names the folder by its name, so it is not found once the folder is renamed or mounted under another name, as in a container. To keep the configuration portable, give the path from the folder with no `..`, such as `id.json`.
- A file outside the folder is saved as the working directory and the path joined as text, so the system resolves it as it would have from where you typed it. This holds in the configuration's folder too: `../shared/pw` typed in `/home/op/configs` is saved as `/home/op/configs/../shared/pw`. An absolute or `~/` path is saved as typed. The command warns, naming the setting and the saved path, whichever folder it runs in: such a path is not found once the configuration is used on another machine or mounted in a container. To keep the configuration portable, move the file into the configuration's folder.
- Where the text it would save is one a load refuses, the command refuses the path, naming the flag and the path as given, before it writes anything: a Windows drive path such as `C:\data\pw`, typed on Linux or macOS in the configuration's folder, which is most likely a path on another machine, or a root-relative `\data\pw` on Windows.

## The `server.provision` block

`connection.server.provision` states an HTTPS endpoint a run calls before it connects to its server. It is a sub-object of `connection.server` on the `sftp` and `webrtc` channels; a `filedrop` connection has no primary server and no block (`serverProvisionOf`, `packages/exchange-file/src/serverProvision.ts`). The field table is [On-demand server provisioning](../EXCHANGE_REFERENCE.md#on-demand-server-provisioning), and the request and its answers are [Server-provisioning endpoint call](SFTP_CONNECTION.md#server-provisioning-endpoint-call).

A `bearer` or `password` in the block's `auth` may be an `@path` reference, resolved as [Local paths the file names](#local-paths-the-file-names) sets out.

`mode` is `start`, or absent. The schema also accepts `create`, because files made for 0.9.0-beta.1 and 0.9.0-beta.2 state it, and no command calls the endpoint of such a block. A refusal of another value names `start` alone.

### Who writes it

- **The operator.** Authors it in the file by hand. A configuration saved from an online `alcove invite` or `alcove accept`, or a quick exchange with `--save`, keeps the block `--server-provision` stated, its credential as the `@path` reference given and not the secret.
- **The mint layer.** Builds none: an exchange file's locator types have no `provision` field.
- **The invitation.** Carries none; each party states its own endpoint and credential.

## A relay entry listing several urls

A `stun` entry or a `turn` entry's `url`, in the connection block or in `connection.invitation_relay`, may list several urls separated by commas, as may a `stun` or `turn` url of an invitation's relay locator. A comma cannot occur in a hostname, so a reader splits the value at each comma and checks each part as its own url, except that a value is read as one url, with no comma a separator, when a part naming no scheme of its own follows a part holding a query string (`splitRelayUrlValue` and `relayUrlListSchema` in `packages/connection-settings/src/connection.ts`).

- **Scheme.** A part that names no scheme takes the first part's, so `stun:a.org:3478,b.org` is read as `stun:a.org:3478` and `stun:b.org`. A part such as `b.org:3478` is a host and a port, not a scheme.
- **TURN credentials.** Each url split from a `turn` entry keeps that entry's `username`, `credential` and `credential_type`.
- **Not split.** A value holding `@` is read as one url, and is refused as a url with a user before its host. So is a value in which a part naming no scheme follows a part holding `?`, as `turn:a.org?transport=udp,tcp`: the comma is inside the query, and the url is refused as not valid. A part after a query that names its own scheme still splits, as `turn:a.org?transport=udp,turn:b.org?transport=tcp`. An empty part, as after a trailing comma, is a part that is not a valid url.
- **Naming a part.** A message names a part that is still not a valid url by its position in the value and the entry's position in the list, never by its text.
- **Writing.** Input typed at a flag or in the web settings is saved as one url per entry. A saved file is not rewritten: the reader splits the entry each time it reads the file, and a command that writes `alcove.yaml` back edits it in place, keeping each relay entry's text as the operator wrote it, never writing the split form or dropping a part.
- **Count bound.** A list of a relay locator, in an invitation or in `connection.invitation_relay`, holds at most 8 urls after the split (`MAX_RELAY_LOCATOR_URLS`).

Every reader refuses a value holding a part that is still not a valid url, and a list naming a url past its bound, wherever the value comes from, except the web app's read of a record it has already stored, or of a backup of one, which keeps the value and holds the record's runs. No reader leaves a part out and uses the others.

- **What a refusal names.** The setting, the part's position, the reason and the fix, never the part's text. `@alcove/connection-settings` marks each such refusal (`isRelayUrlRefusalIssue`), so a reader that otherwise names only the settings it refuses also shows this one.
- **Typed input.** A partner's invitation, `alcove invite --stun` or `--turn`, and the web app's Connection settings refuse the value as it is entered or decoded.
- **A saved file.** The CLI refuses to load it: to run, for `alcove config set`, an offline `alcove invite`, `alcove accept` comparing an existing configuration, `alcove terms update` or `alcove terms apply`, and for `alcove check`. The console refuses to open it, and the web app refuses to import it.
- **What the browser stored.** A record holding such a value loads with the value kept as stored, and runs neither on its schedule nor from its page while the value stands ([Record shape](MANAGED_EXCHANGE_RECORD.md#record-shape)). A stored invitation holding one is removed, and the inviter's screen says why. A backup of such a record is read the same way, so a restore does not refuse the value as a url.

## Writing a configuration back

A tool that writes an `alcove.yaml` from settings it holds -- the console
handing off an exchange authored in it as the file a scheduled command-line
run loads (`apps/console/src/jobs/handoff.ts`) -- writes it through
`serializeExchangeDocument`, the same function `saveConfig` calls. What
that promises, and what it does not, is bounded:

- **Byte-stable: a parse result's key order and the guidance comments.** The
  writer is handed a spec that came out of `ExchangeSpecSchema`, so its key
  order is the schema's declaration order and its connection block carries the
  comments `annotateConnectionGuidance` attaches. Two callers handing it the
  same parse result write the same bytes, and a document it wrote re-writes to
  itself.
- **Not round-trippable: the file's own presentation.** An operator's own
  comments, their key order, their quoting and flow style, and a `tab` or `\t`
  `csv_delimiter` spelling `normalizeCsvDelimiter`
  (`packages/csv/src/csvDelimiter.ts`) folds to the character are
  properties of the file rather than of the document, and a read-and-write
  cycle states the document. The promise is a file byte-compatible with what
  Alcove writes for those settings, not with an arbitrary hand-authored file.
- **An in-place edit does not go through this writer.** `alcove config set`,
  like the other commands that edit an existing `alcove.yaml` in place
  (recording a pin, saving a run's columns and cleaning, applying a terms
  update), changes the parsed document itself
  (`editConfigInPlace`, `packages/party-files/src/configInPlaceEdit.ts`): every line
  it does not change keeps its bytes and comments. The console's save of an
  opened configuration makes the same edit, on any channel, so it keeps them
  too. A terms block that save replaces is written whole, and is left
  as the file states it where it loads to the same block. A comment on the line of a
  single value the edit changes is kept. What such an edit loses -- a comment
  on the line of a list or mapping it replaces, a flow collection rewritten
  whole, an escaped value in a rewritten flow mapping spelled another way --
  is listed in `docs/CLI.md`, Configuration. Each such edit is refused,
  writing nothing, where the value it changes or a mapping on its key path
  has a YAML anchor, is an alias, or holds a merge key, and the refusal names
  that line (`refuseAnchoredWrite`, `packages/party-files/src/configInPlaceEdit.ts`). An
  edit is refused the same way where the value it replaces or removes defines
  an anchor that an alias outside that value uses, and the refusal names the
  anchor's line. A run that records a value into its configuration after
  making contact makes the same check on that value's key path before it
  connects (`assertRunConfigWritesUnanchored`), with two exceptions. A
  partner's changed linkage terms taken on at a terminal are checked when the
  change arrives, inside the terms exchange and before any linkage key or
  payload moves. The columns and cleaning a run saves are checked when it
  saves them, after it has succeeded, and a refusal there is a warning
  (`saveRunColumns`, `apps/cli/src/runColumns.ts`).
  `alcove invite` keeping a configuration makes the check before it creates a
  server or an invitation.

  Three limits of such an edit, measured with `alcove config set`:

  - Removing a setting can also remove the comments above it, those a blank
    line separates from it included.
  - Where the unchanged lines cannot be matched after the edit, the whole file is
    written with standard indentation, comments kept (measured: removing the
    first key of `connection.options` or `connection.server`, with a blank line
    after it, in a file indented by four spaces).
  - The edited file is checked as a file that loads, so a placeholder host that
    `alcove exchange` refuses
    (`connection.server.host: REPLACE_WITH_SFTP_HOST`) can be written.
- **Not loaded: two `role` and `is_payload` pairs.** A `metadata` column
  stated as `role: payload` with `is_payload: false`, or `role: ignored` with
  `is_payload: true`, has no choice in the console's column step, so the console
  reports `metadata` as not loaded and writes that column back as `role: ignored`
  with `is_payload: false`, sending it exactly when the file's own pair does.
  Measured in `apps/console/test/serverAndPage/inviterConfigurationLoad.test.ts`.
  A quick exchange with `--save` writes the first pair for
  [each column it held back](../CLI.md#what-a-quick-exchange-saves), except the
  one that labels the rows.

## Versioning and compatibility policy

The hosted web application is continuously deployed; a CLI in the field is
pinned to whatever version of the library its release shipped with. A newer web
app can therefore mint a file whose schema is newer than an older CLI's. The
file states a format version so that an older CLI reads every file it can, and
refuses by name every file it cannot.

### The format version

The top-level `format_version` is a positive integer. It is distinct from
`linkage_terms.version`, a retired optional field that older terms may state,
kept as written and never compared
([`linkage_terms.version`](../EXCHANGE_REFERENCE.md#linkage_termsversion)).
It is optional in a hand-authored file, where its
absence means 1, and every file Alcove writes states it. This build reads
versions 1, 2, 3, 4 and 5 (`EXCHANGE_FILE_VERSION_POLICY`,
`packages/exchange-file/src/exchangeSpec.ts`).

The format's version table (`FormatVersionPolicy`,
`packages/document-schema/src/formatVersion.ts`) lists each field a version after
the first adds: its path, the version that adds it, the value an older
reader takes its absence to mean, where it has one, and whether a file
declaring an earlier version may hold it.
An entry may also name a value a version adds to a field an earlier version
has, at a path that steps into each element of an array; the entry then
counts only where the field holds that value.

| Field | Added in | Read in an earlier version |
| --- | --- | --- |
| `connection.sftp_relay` | 2 | yes |
| `key_store` | 2 | yes |
| `linkage_terms.linkage_fields[].type` holding `common_id` | 4 | yes |
| `metadata[].type` holding `common_id` | 4 | yes |
| `allowed_blank_columns` | 5 | yes |

Version 2 is the version a file holding either field is written at.
`0.9.0-beta.1` refuses both fields, and its `alcove exchange` refuses a
version-2 file by its version, naming both versions, rather than by the key.
This build reads either field in a version-1 or unversioned file too, so an
operator who adds `key_store` to a file `alcove init` wrote, or
`connection.sftp_relay` to a connection block, need not change its version.
So a version-1 file may hold either field, both or neither, and its
version does not tell a reader which.

No field needs version 3: the one it added, `signing.partner_predecessor`, is a
[removed setting](#removed-settings). A file declaring version 3 still reads.

Version 4 is the version a file whose linkage terms or metadata hold the
`common_id` type is written at
([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#common_id)).
Every earlier build refuses the value, and `0.9.0-beta.2` refuses a
version-4 file by its version, naming both versions.
This build reads the value under an earlier version too, so an operator who
types a column `common_id` by hand need not change the file's version.
`alcove terms apply` also keeps the file's version when it writes a partner's
terms in place, so terms it applies that hold `common_id` can leave the file
below version 4.
An earlier build refuses either file at the type rather than by its version.

Version 5 is the version a file holding `allowed_blank_columns` is written at
([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#allowed_blank_columns)).
Every earlier build refuses the key, and a build that reads up to version 4
refuses a version-5 file by its version, naming both versions.
This build reads the key under an earlier version too, so an operator who
adds it by hand need not change the file's version; an earlier build refuses
that file at the key.

`parseExchangeSpec` and `safeParseExchangeSpec` check the version in two places:

- A `format_version` above the newest the reader reads is refused before any
  other check, naming both versions, so the fields of a newer file are never
  reported one by one.
- After the schema parse, the reader derives the version the present fields
  need from the table, leaving out each field read in an earlier version. A
  declared version below it is refused at the field, naming the field and the
  version it needs.

### What a written file targets

Every writer of the file writes it at the lowest version its content needs
(`atLowestExchangeFileVersion`, `packages/exchange-file/src/exchangeSpec.ts`).
The writers are the web application's minting, `alcove init`, the
configuration `alcove invite` and `alcove accept` save, the console's run
configuration and export, and the web application's command-line and backup
exports. Each
leaves out every field that holds the value an older reader takes the field's
absence to mean, then states first, as `format_version`, the version the
remaining fields need, whatever version the document it started from declared.
A written file that uses no field newer than an older CLI's version is
therefore one that CLI reads. An in-place edit of an operator's file, such as a
pinned fingerprint or an applied terms update, changes only the field it writes
and leaves `format_version` as the file states it.

### The informational block

The top-level `about` block holds notes about the file that no reader acts on:
the mint time (`minted_at`), the minting build (`minted_by`), a `label`, a
`comment`, and a form hint (`form_hint`). A reader of any version skips every
member of it, a member it does not know included, and a consumer that writes the
document back holds the block unchanged. Every other position of the file is
strict, as the cases below describe.

### What an older CLI does with a newer file

The observable outcome depends on where the field diverges, and the cases differ
sharply:

- **An unknown top-level key is rejected loudly.** `ExchangeSpecSchema` is a
  `z.strictObject`, so a key the older CLI's schema does not know -- whether a
  newer web app's addition or an operator's typo -- is reported from
  `loadConfig` as a load-time `UsageError` (CLI exit 64) naming the key, and the
  exchange never starts. One top-level key is an enforcement record whose
  absence is a valid state (`expected_partner_deduplicate`), so stripping a
  misspelling of it would silently disable the control it names; that hazard
  governs the whole top level rather than being spot-checked key by key.
  `alcove invite`, `alcove terms update` and `alcove record verify --config-file`
  read only the blocks they use, so they do not run this check: an unknown
  top-level key, a retired one included, is refused by the file's next
  whole-file load (`alcove exchange`, `alcove terms apply`), not by them.
- **An unknown field inside a spec block is rejected loudly too.** The blocks
  themselves (`linkage_terms`, `metadata`, `standardization`, `connection`) strip
  unrecognized keys on parse, the `connection` union's webrtc member excepted
  (below): they are built from different Zod constructs -- an object for
  `linkage_terms`, an array for `metadata` and `standardization`, a discriminated
  union for `connection` -- and strip is the behavior they share. `parseExchangeSpec`
  does not leave it there. It compares the document against its own parse result
  and reports every key the parse did not read as an `unrecognized_keys` issue at
  the block holding it, naming the key in the file's own snake_case spelling
  (`packages/document-schema/src/unreadKeys.ts`), so an older CLI reads a newer web
  app's added field as a load-time failure rather than running one field short.
  What makes the strip unacceptable on its own is the writer side: a consumer that
  loads a file, edits part of it, and saves it writes the PARSE RESULT, so a
  stripped key is gone from the next file too (the rule below).
- **An unknown enum value is rejected loudly.** A field whose value changed to
  one an older schema does not accept -- a new `algorithm`, a new
  `linkage_strategy`, a new semantic `type`, a new `channel` -- is a
  `z.enum`/`z.literal` the older schema rejects. `loadConfig` reports the
  `ZodError` as a load-time `UsageError` (CLI exit 64) naming the field. The
  exchange never starts.
- **The `authentication` block and a webrtc `connection` are validated
  strictly.** Like the top level and unlike the sibling spec blocks,
  `AuthenticationSchema` and the `connection` union's webrtc member are
  `z.strictObject`s: an unrecognized key is rejected, not stripped, because each
  holds an operator control a typo must not silently disable --
  `token_max_age_days`, which bounds token age, and `allowed_relays`, which
  decides which relays this party contacts. A newer
  application that adds a webrtc connection field is therefore rejected by an
  older CLI rather than narrowed, the trade the top level already makes. A
  minted file never includes the `authentication` block, and a
  locator-composed webrtc connection holds `server` and, where the invitation
  named a relay, `invitation_relay` -- which a CLI predating that field
  rejects.

The critical property across all four cases: an incompatibility is reported as a
loud load-time validation error, never a silent reinterpretation of a value into
something it did not mean and never a run over a subset of what the file states.

`alcove invite` is outside that property where it reads a connection block
alone, measured for `connection.sftp_relay`. A CLI that predates the field was
run on a file whose sftp connection holds it:

- `alcove exchange` refused the file at load, exit 64, with
  `connection: Unrecognized key: "sftp_relay"` and the newer-version sentence
  below, before any connection opened.
- `alcove invite`, offline from the same file, read the connection block alone,
  whose parse drops the key without a report. It exited 0 and printed an
  invitation naming the server and no SFTP relay, so a partner using the web
  app reaches the server only through a relay of their own.

That file declared version 1 or no version. A file Alcove writes with the field states
`format_version: 2` ([The format version](#the-format-version)), which the
same CLI's `alcove exchange` refuses by its version instead, and its
`alcove invite` reads as above.

An unknown-key refusal worded by the schema ("Unrecognized key") ends with a
fixed sentence: if the spelling is intended, the file was made by a newer
version of Alcove, so use that version or a newer one
(`NEWER_EXCHANGE_FILE_HINT`). The key it names comes from the file and is
printed as the refusal's other operator-written text is. A key holding a colon,
as YAML reads a setting typed with no space after its colon, is named only up to
and including that colon, with the step to put a space there in place of the
newer-version sentence. Only a colon cuts the name, so any other unknown name is
printed whole, and a value typed into it is printed with it.

### Writing at the lowest version

A file Alcove writes states the lowest format version its content needs and
leaves out a field holding the value an older reader assumes for its absence,
including when it writes back a document it read.
A file that uses no newer field is therefore read by every Alcove that reads
its version. Alcove builds from before format versions refuse the
`format_version` key, since their exchange-file schema is strict; each predates
`0.9.0-beta.1`, before which partners upgrade together. A file that does use
one is refused by an older reader, naming the version or the field, rather
than read short of it.

The rule covers fields a version adds. A change to the shape or meaning of a
field the schema already holds is not one an older reader can be made to read:
it moves the version and takes a migration step, as the next section states.

### Reading what a shipped build wrote

Every build from `0.9.0-beta.1` on reads each `alcove.yaml` and key file as
any served build from `0.9.0-beta.1` on wrote it. A served build is an image a
release shipped, or a page production served
([RELEASES.md](../RELEASES.md#compatibility-policy)).

- **Backward.** A change to either file's schema or to a reader of it keeps
  every file a served build wrote readable, with the meaning it had there.
  The `shippedStoredFormats.repository.test.ts` of `packages/exchange-file` reads
  the `alcove.yaml` and the `shippedStoredFormats.test.ts` of
  `packages/session` the key file as each shipped
  image's CLI wrote them, from the release's directory under
  `packages/testkit/shipped/`, and compares what it reads with the expected
  value beside each file. Each release adds its own, and the
  test fails for a release `CHANGELOG.md` names with no directory. It reads
  the files a production page wrote the same way, from a directory named for
  the page's commit: the exchange file the inviter's page downloads, and the
  `alcove.yaml` and key file of the web app's command-line export
  (`apps/web/src/psi/managed/managedCronExport.ts`).
- **Forward.** A change that a served build would refuse or misread in a file
  this build writes moves that file's version, `format_version` for
  `alcove.yaml` and `version` for the key file, with a migration step from each
  earlier version. Raising a number's maximum is the exception: it moves no
  version, and an older build refuses a value above its own maximum, naming the
  setting. A version no served build wrote absorbs later changes.
- **The step for `alcove.yaml`.** A version that only adds fields reads every
  earlier version's file as written, through the version table
  ([The format version](#the-format-version)), and a writer states it only in a
  file that uses an added field
  ([What a written file targets](#what-a-written-file-targets)). A change to
  the shape or meaning of a field the schema already holds takes a step that
  moves an earlier file to the new form before the schema reads it.
- **The step for the key file.** A step of `KEY_FILE_MIGRATIONS`
  ([The key file schema](#the-key-file-schema)). A key file kept in a
  `key_store` is the same document and follows the same rule.

A version move reaches a served build only where that build checks the
version. At `0.9.0-beta.1`, `alcove exchange` refused a file stating
`format_version: 2`, naming both versions, and an offline `alcove invite`,
which reads the blocks it uses, read the same file and exited 0.

Limits:

- A page's files are added by hand, for each promotion of `main` that changes
  what the page writes, and no check fails for a production build without a
  directory. The directories present cover every page production served from
  `0.9.0-beta.1` up to and including `fa83f9ffc`; the fixtures' README names
  the served commits each directory covers.
- A page's fixtures cover the shapes the fixtures' README lists, not every
  combination of settings the page writes.
- A webrtc connection's `ice_provision` is refused at load from this build on.
  No `0.9.0-beta.1` writer produced it, and that release refused to run a file
  holding it.
- An `allowed_relays` entry holding a comma is refused at load with the
  `allowed_relays` form message. `0.9.0-beta.1` read it as one host, which
  matched no relay.
- A `signing.mode` of `session-derived` is refused at load from this build on.
  `0.9.0-beta.2` `alcove config set` wrote it, and no release from
  `0.9.0-beta.1` on signed a receipt in that mode.

## What a consumer does with a setting it cannot honor

A configuration is a configuration: one file, valid against one schema, readable
wherever Alcove runs. Three applications read it -- the CLI, the console, and the
web application -- and they do not run the same exchanges or offer the same
editors, so a file valid against the schema can name a setting the application in
front of it cannot run.

This is a different question from the version-skew cases above, and the two are
settled separately: there the field is one the BUILD does not know, here it is one
the build knows and the CONTEXT cannot run.

What each application does with each setting it reads is tabulated in
[EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#where-each-setting-is-edited).

### The three outcomes

A consumer reading an exchange file MUST take exactly one of these for every
setting the file states.

- **Honor it.** The setting is read and applied, or it is enforced -- the ordinary
  case, and the only one that needs no words to the operator.
- **Hold it unchanged.** A consumer that cannot apply or edit a setting but can
  keep it MUST write it back out with the value it read, and MUST state which
  settings it holds without an editor, so the operator knows what this surface
  will not let them change and where to change it instead.
- **Refuse the load.** A consumer that can neither apply nor hold a setting
  refuses the whole document, naming the setting and the limit that stops it --
  as the web application refuses a connection credential it would have to store,
  such as an SFTP `private_key` written as a value rather than an `@path`.

Dropping a setting is not among them. A consumer MUST NOT load a document with a
setting silently discarded, and MUST NOT write a document short of a setting the
one it read stated. That rule is what the unread-key refusal above enforces for a
key no schema block reads, and it is why `saveConfig` and the web application's
export write a document holding every field their input held. A document writing
one setting under two spellings of its key -- the snake_case the file writes and
the camelCase the parse works in -- is refused on the same rule, by the case
conversion ahead of the schema, which would otherwise keep only one of the two.

### Settings no run can use

The schema takes some values no run can use, or that a run would take and give
every record no value or the same one. It takes them so that an exchange the web
app saved or a backup already holding one still opens. A command
that reads an `alcove.yaml` refuses them once the schema has taken the file
(`unusableSettings`, `packages/exchange-file/src/unusableSettings.ts`), naming the
setting and the form it takes, before it writes anything or connects to
anything, except a `key_store` it reads first where a bullet below says so.

| Setting | Refused |
| --- | --- |
| `connection.server.host`, `sftp` | Anything but a server name or IP address alone: a url, a user, a port, a path, or a space |
| `connection.server.username`, `sftp` | An empty value; and an absent one, for a run given no `--server-username` |
| `connection.server.private_key` | Text that is neither an `@path` reference nor a private key. A private key is told by its first line, so one cut short after that line passes here, and the run fails when it reads the key |
| `connection.server`'s `host`, `port` and `path`, `webrtc` | What a run cannot dial: a `host` that is not a server name or IP address alone, or holds a control character, port 0, or a `path` that does not start with `/` or holds `?`, `#`, `@`, `\` or a space |
| `connection.server`'s `path`, `inbound_path` and `outbound_path`, `sftp`; `connection`'s, `filedrop` | A NUL character |
| `connection.server.provision` | A `host`, `path` or credential the call cannot be made with. A block with `mode: create`, which nothing calls, is not judged |
| A setting that takes an [`@path` reference](#the-settings-that-name-a-path) | An `@` with no path after it, anywhere in the map for `connection.provider_options`. The schema itself refuses it in `key_store.auth.service_account_token` |
| `connection.turn` and `connection.stun` | A url whose port is not from 1 to 65535, or that has more after its scheme than a host, or an IPv6 address in brackets, with at most one port, such as `turn:alice:password:3478`. An IPv6 address without brackets, or with a zone such as `%eth0`, is refused |
| `connection.options.peer_id`, `sftp` and `filedrop` | A `/` or a NUL character, or a value that starts with `._` |
| `connection.provider_options`, `sftp` | A `keepaliveInterval` or `keepaliveCountMax` that is not a number, a `strictVendor` that is not `true` or `false`, an `algorithms` that is not a map, or a `cipher`, `hmac`, `kex`, or `compress` under it that is neither a list nor a map, a blank one included |
| `standardization`, an `output` | A name no linkage field has |
| `standardization`, a step | A function Alcove does not have, a `params` key the function does not take, or a value it cannot run with, such as a pattern outside the [transform regular expressions](TRANSFORM_REGEX_DIALECT.md) |
| `standardization`, a `parse_date` step | An `input_format` that matches no date, or an `output_format` that holds no part of one |
| `standardization`, a `substring` step | Bounds that read nothing from any value: `start` or `length` left out or not a whole number, `start` or `length` 0, or a negative `length` with a `start` of -1 or with `start` plus `length` of 1 or more |

- **Who refuses.** `alcove exchange`, and `alcove accept` comparing an existing
  configuration, exit 64. So does an `alcove config set` that writes such a value
  (**Correcting one**, below). So do the commands that read part
  of the file, for that part: an offline `alcove invite`, for `standardization`
  and for the connection where the invitation takes its address from it;
  `alcove terms update`, for `standardization`; and `alcove relay check` and
  `alcove relay enroll`, for `connection.turn` and `connection.stun`.
  `alcove check` lists each one beside the other problems and exits 78, and the
  console shows that list when it opens the file. `alcove terms apply`, and the
  terms change of a run already started, refuse none of them. An offline
  `alcove invite` from a configuration with a `key_store` reads the store before
  it judges a `filedrop` connection, or an `sftp` one with no `provision` block.
- **What a flag replaces.** A run, and an `alcove accept` over an existing
  configuration, do not refuse the file's value where a flag given to them
  replaces that value: `--server-username`, `--peer-id`, `--server-provision`,
  or the flag of an SFTP credential. An empty `--server-username=`,
  `--server-password=`, `--server-private-key=`, `--peer-id=` or
  `--server-provision=` is refused (exit 64), by every command that takes the
  flag. An empty `--server-private-key-passphrase=` is taken, and the empty value
  replaces the file's.
- **An absent `username`.** Refused by a run, `alcove accept` making one
  included, and listed by `alcove check`. The other commands take such a file.
  `alcove accept` over a configuration with a `key_store` reads the store before
  it refuses this one, since what the store holds decides whether the run uses
  the file's connection.
- **Correcting one.** `alcove config set`, and a console save, which edits
  through the same code, read a file holding such values, and correct them one
  at a time or together. An edit is refused, and nothing is written, for a
  setting it leaves unusable where the edit gives that setting, or a block
  holding it, even as the file already states it; or where the setting was not
  unusable before the edit, such as a `connection.server.provision.host` that
  removing `mode: create` puts to use. The refusal names each such setting and
  no other. Any other unusable setting left in the file is warned of. A
  `standardization` step or output, an entry of `connection.turn`, and a
  provider option, which `alcove config set` cannot change, are only ever warned
  of, also where a console save itself writes the step.
- **A file the schema refuses.** An edit of settings is written where the edited
  file loads, so it can correct such a file: a missing folder path, or a value of
  the wrong type. Of the settings no run can use, it is then refused only for one
  it gives, and the others are warned of. Where the edited file would not load,
  nothing is written, and the refusal tells a problem at a setting the edit gives
  or removes from any other. An unknown key, which no edit can name, is corrected
  in the file. An edit of the terms, or of the `connection.turn` list, needs a
  file that loads.
- **A setting stated in two spellings.** An edit of a setting the file states as
  both `csv_delimiter` and `csvDelimiter` keeps the snake_case line and removes
  the other, which counts as a change: it is written only where the file then
  loads, and it is listed. The checks of `signing.identity_file` and `key_store`
  take every value stated, in either spelling, whatever else in the file is
  wrong. A `key_store` block that does not say which secret it names, or whose
  address, mount, or path the schema refuses, is left out, since no run read
  from it.
- **What a refusal names.** An entry of `connection.turn` or `connection.stun` by
  its place in the file, or by the list alone where the place is not known.
- **What a refusal holds.** A refusal under this rule never holds a host, a
  relay url, a private key, or any part of a credential.
- **A password that begins with `@`.** Text after an `@` is read as a path, so a
  run or `alcove check` that cannot read the file names that path, and a password
  that itself begins with `@` is shown there. Keep such a password in a file and
  write `@` and that file's path.
- **What the console sends.** The console sends the operator's browser the
  file's own host and coordination-server path, as written, to fill its form.

The web app holds the runs of a saved exchange over the settings in the table a
run in the browser reads
([MANAGED_EXCHANGE_RECORD.md](MANAGED_EXCHANGE_RECORD.md#a-setting-no-run-can-use)).

Not refused by this rule: a step in `linkage_terms`, which both parties agreed
on and neither can correct alone, and `connection.invitation_relay`, which the
partner's invitation sets. A new invitation holding such a step, or a connection
setting this rule refuses, is refused where it is made and where it is opened
([INVITATION_TOKEN.md](INVITATION_TOKEN.md#accepting)).

### Settings a run does not use

A run takes a well-formed setting that it does not use, and warns of it once, on
one line of stderr naming the setting and what to do. `alcove relay check` and
`alcove relay enroll` give the same lines for the file they read, except the one
for `connection.stun`, and an online `alcove accept` gives those for the
connection it runs with. `alcove config set`, `alcove terms apply` and an
`alcove accept` over a kept configuration give the lines for
`authentication.shared_secret` and `expires`. Each leaves the setting in the
file, reads the rest whatever the setting's value, and never states the value.
`alcove check` gives them in the same words
(`unusedSettings`, `apps/cli/src/commands/check.ts`), as [warnings and not as
problems](CLI_STDOUT_LINES.md#a-setting-a-run-does-not-use).

| Setting | Not used |
| --- | --- |
| `connection.provider_options`, `sftp` | A name that is not [an option Alcove takes](../EXCHANGE_REFERENCE.md#connectionprovider_options), under `algorithms` included |
| `connection.provider_options.algorithms`, `sftp` | A `cipher`, `hmac`, `kex`, or `compress` that is an empty list, or a map with none of `append`, `prepend`, and `remove`. The run then offers the SFTP library's default algorithms of that kind |
| `connection.provider_options`, `webrtc` | Whatever it holds, with one warning for the block |
| `connection.server.username`, `webrtc` | Always: a coordination server takes no username |
| `connection.stun`, `webrtc` | An empty list, where the run then uses [the built-in STUN server](../CLI.md#stun-and-what-it-discloses). Where `connection.allowed_relays` left out every TURN url, the warning is at that setting |
| `connection.options.ignore_files_older_than_ms`, `sftp` and `filedrop` | Without `retain_files: true` |
| `authentication.shared_secret` and `expires` | Always: both come from the key file or the `key_store` |
| `connection.server.provision`, `sftp` and `webrtc` | With `mode: create`, whose endpoint nothing calls. `alcove invite` [warns of it](../EXCHANGE_REFERENCE.md#configurations-with-mode-create) in its own words, and `alcove config set` and a console save refuse to write that mode |
| `linkage_terms.payload.send` | A column listed again, which is read once, and a column the input file does not have, which is not sent |
| `metadata` | `is_payload: true` on a column with `role: ignored`, which is never sent. One warning names every such column |

A flag a run does not use draws such a warning too, naming the flag, on every
command that connects: `--ignore-files-older-than` where the run does not keep
exchange files, and a `--server-*` sign-in flag or `--server-port` given for a
shared folder.

Limits:

- Only a run reports a `payload.send` column the input lacks: `alcove check` takes no input file.
- A `payload.send` column that the input has and the metadata does not send draws no warning: the display before an `alcove exchange` run names it, with the edit that sends it (`renderExchangeDisclosure`, `apps/cli/src/exchangeDisclosure.ts`).
- Under `algorithms`, each kind is checked only for being a list or a map, and for being an empty list or a map with none of `append`, `prepend`, and `remove`. The entries of a list are not checked, nor the values in such a map, nor a key beside one of those three. A name in a list, or under `append` or `prepend`, that the SFTP library does not know fails a run as it dials, before it reaches the server, with an error naming `connection.provider_options.algorithms`; `alcove check` does not report it. A name under `remove` that is not among the library's defaults removes nothing, and neither `alcove check` nor the run reports it.
- A negative `keepaliveInterval` or `keepaliveCountMax` is neither refused nor warned of.
- `alcove check` gives no line for an empty `stun` list where a `turn` entry names a provider, whose answer decides whether the run uses the built-in server.
- The warning that `connection.allowed_relays` left out every TURN url quotes the urls it left out, those the partner's invitation set included, which no rule here refuses.
- `alcove check` gives no line for an empty `stun` list while it reports a problem with an entry of `connection.turn`, since the line can quote that entry's url, which may hold a credential.

### Removed settings

Two keys are not settings, but files written while they were hold them:

- `connection.options.unexpected_files`, on `sftp` and `filedrop`
  (`withoutUnexpectedFiles`, `packages/exchange-file/src/exchangeSpec.ts`).
- `signing.partner_predecessor`, which a run of Alcove 0.9.0-beta.2 wrote beside
  the partner's pin (`withoutPartnerPredecessor`, in the same file). What a
  partner's new signing key takes is in
  [SIGNED_RECEIPT.md](SIGNED_RECEIPT.md#changing-a-signing-key).

A reader loads such a file whatever the key's value, one of the wrong type
included, and applies nothing from it. The limits on the whole file still reach
inside that value: one holding a setting in two spellings
([The three outcomes](#the-three-outcomes)), or nested or sized past the
[parse limits](PARSED_INPUT_BOUNDS.md#application-layer-parsed-input-bounds), is
refused as it is anywhere else in the file. A file written from the loaded settings does not
hold the key, and a command that edits the file in place leaves its lines as
they are. These are the only exceptions to the rule against dropping a setting:
any other unknown key of either block is refused.

### The record that must survive

One per-party record is fail-closed: `expected_partner_deduplicate`, the
terms-side enforcement record ([Terms-binding consent](#terms-binding-consent)).
Its ABSENCE is a valid state that turns the control off, so a consumer that loses
it silently disables an enforcement the operator wrote.

A consumer that would drop it refuses the load instead. It has no "hold it
unchanged" option to fall back on: holding a record it cannot enforce is the same
failure, one exchange later.

### How a setting is named

Every refusal and every notice names the setting as the FILE spells it: the block
PATH holding it is given in snake_case (`connection.server.port`,
`linkage_terms.deduplicate`) regardless of how the file spelled that block, while
the KEY at the end of the path is given as the document itself spells it, rather
than the camelCase of the parsed shape. The key a refusal names is the key the
document holds, so one written in camelCase or
outside either convention is named its own spelling: a reader that converted the
parsed name back to snake_case would name a line the file does not hold. When
the reason itself opens with the key, the refusal names the block path and
leaves the key to the reason (`connection: path must be an absolute path`), so a
key is named once. A name is all that is named -- a setting's VALUE can be a
credential and stays out of both, with the exceptions below.

- **A shared folder that is not a full path.** The refusal names the setting, the
  folder name the file holds there, escaped and cut, and the `alcove config set`
  command that sets it. A partner's invitation can have given that name, so a
  quote inside it is doubled, which keeps it from ending its quotation, and the
  command never holds it: it shows `PATH` in its place. Where the file names one
  shared folder and also one for a direction, the refusal says so, with no
  folder name and no command, and names the file's other problems. Where the
  file's shared folder is not set, an edit that leaves one without a full path
  is refused in the same words, without a folder name the edit gave or one that
  repeats a value it gave. Its command works on the file as it is: it sets every
  folder that is not a full path there, and removes each folder setting the edit
  removes.
- **A `format_version`, `provision.mode`, `peer_id` field, or WebSocket relay
  url the schema's own message repeats.** The refusal of a file as it stands
  repeats it. The refusal of an edit gives the same reason without it, since a value the edit
  gave may be a secret pasted by mistake. Any other reason that repeats a given
  value of four characters or more is replaced by one that does not, unless the
  value is true, false, or a word its setting takes as one of a fixed set, such
  as a channel.

## Payload-disclosure consent

Both payload directions are agreed terms. `linkage_terms.payload.send` names the
columns a party sends and `payload.receive` the columns it receives, and the
terms exchange compares each party's `receive` against the send set the other
party's run states, before any key or payload moves
([EXCHANGE_REFERENCE.md](../EXCHANGE_REFERENCE.md#linkage_termspayload),
[TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)). No local record
beside the terms holds either set, and the invitation token and the terms update
state the columns only in their terms.

The set a party's run states as its send is `disclosedColumnNames(metadata)` --
the names `isDisclosedToPartner` selects and `preparePayload` transmits -- never
a separately authored list, so the set compared at the terms exchange is the set
the payload step sends. After the payload exchange, a party that receives
payload compares the received column names against the partner's agreed
`payload.send` (`assertPayloadMatchesAgreedSend`), and the run ends with a
`protocol` error, before its result is returned, when they differ. A party that
receives no payload at all refuses any column sent to it instead
([The no-output send gate](#the-no-output-send-gate)).

### Absent, empty, present

The three states of `payload.receive` are distinct, and the distinction is the
disclosure control:

- **Absent** compares nothing. A recurring run fills it on its first run ([An
  unset `payload.receive` is filled on the first
  run](#an-unset-payloadreceive-is-filled-on-the-first-run)); a one-off run takes
  what the partner sends.
- **Present and empty** is strict, and is *not* the absent case. `[]` asserts
  "nothing", and a partner stating any column is refused at the terms exchange.
- **Present and non-empty** is strict in both directions: a narrowed set is
  refused exactly as a widened one is, because the exchange record and the
  partner's consent surface state the agreed set.

Laziness relaxes only the declaration check, never what is disclosed.
Transmission stays governed by each sender's own `isDisclosedToPartner` metadata,
so a lazy receiver still receives only what the sender's metadata transmits.

How a party arrives at its list, by exchange mode:

- **Invite/accept.** Every mint states the inviter's `payload.send` from its
  metadata ([The send side is in the agreed
  terms](#the-send-side-is-in-the-agreed-terms)), and the acceptance mirrors it
  into the acceptor's `payload.receive` (`deriveAcceptedLinkageTerms`), so the
  list the acceptor consented to is the one every later run compares. An
  inviter whose own `payload.receive` is unset fills it on its first run.
- **Zero-setup.** Neither party holds the other's metadata in advance, so the
  first exchange compares nothing. Each party infers its metadata in direct
  mode, so its send set is every input column whose name inference does not
  recognize as a linkage key
  ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md#type-inference-from-column-names)).
  A `--save` run fills `payload.receive` from
  the partner's declared send set and writes it into the config it saves.
  It writes its own inferred metadata there too, so the recurring run that
  follows states the same send set.
- **Recurring.** Both parties' configurations hold both lists, and each run's
  terms exchange compares them.

### The send side is in the agreed terms

No local record holds a party's send set. Every mint -- `alcove invite` online,
offline from an input file, or from a configuration, and `alcove terms update` --
states `payload.send` as the columns its metadata discloses
(`termsStatingDeclaredPayloadSend`), and writes the list into the configuration
it writes or reuses where that configuration leaves it unset or names other
columns ([A stated `payload.send` that differs from the
metadata](#a-stated-payloadsend-that-differs-from-the-metadata)). An acceptor's
mirrored `payload.receive` (`deriveAcceptedLinkageTerms`) therefore holds the
inviter's send set inside the agreed terms, which the agreed-terms hash covers.
A mint from a configuration with no `metadata` block states nothing, since the
set is known only from the input file the mint does not read; the partner's
receive list is then filled on its first run.

At every run a party states its send set from its metadata at the terms
exchange, an acceptor included, so a send set that changed on either side meets
the partner as a terms change before any key or payload moves
([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)).

### A stated `payload.send` that differs from the metadata

Every mint -- `alcove invite`, `alcove terms update`, the web re-invite and the web
terms update -- and every run states `payload.send` as the columns the metadata
discloses (`termsStatingDeclaredPayloadSend`) in place of a present list naming
other columns, keeping a description authored for a column in both. `alcove
invite` and `alcove terms update` rewrite the configuration's list to the stated one
before printing, with a warning naming the file; the web re-invite and terms
update state it from the stored document's metadata. A partner holding the
earlier list meets the difference as a terms change at the terms exchange
([TERMS_EXCHANGE.md](TERMS_EXCHANGE.md#a-terms-change-at-the-terms-exchange)).

The web app's first mint (`generateInvitation`) refuses the pair instead
(`assertPayloadSendDisclosed`), as a check on the terms its own editor composed,
which derives `payload.send` from the same metadata. That check holds a present
`payload.send` to exactly the disclosed set in both directions; its empty case is
gated on this party's own `output.share_with_partner`, since with the partner
entitled to no result nothing crosses whatever the metadata discloses.

### The no-output send gate

The payload channel is gated on output entitlement, closing the one-sided
disclosure analyzed in
[one-sided-disclosure.md](../notes/one-sided-disclosure.md): `runExchange`
transmits payload only to a partner whose agreed terms entitle it to the result
(`output.expects_output`), so a non-receiving helper -- which learns no matched
records -- is sent no payload. The receive side fails closed as a safety check: a
party with `expects_output: false`, and either party to a count-only run, aborts
as a `ConnectionError` of kind `protocol` (CLI exit 76) if it is sent any payload
column regardless (`assertNoPayloadReceived`). The check runs after the payload
exchange, where the exchange record is already owed, so an aborted run still
writes a record, marked terminated (see
[EXCHANGE_RECORD.md](EXCHANGE_RECORD.md#when-a-record-is-owed)). This is enforced in
the protocol, alongside the schema rule forbidding a no-output party from
declaring `payload.receive` columns; it is left neither to the data dictionary
nor to operator discipline.

A party that receives payload holds what arrives to the partner's agreed
`payload.send`, compared as a sorted list by exact name, so a repeated name is refused even beside every agreed one: a column the list does not
name, or a listed column left out, aborts the run the same way, at the same
point and with the same record. The refusal message names no column; the
terminated record still commits the payload as received, so its
`governance.payloadReceived` holds the received column names. A run in which
none of the partner's rows matched receives no payload columns at all, and
that passes.

### An unset `payload.receive` is filled on the first run

A party states, in the terms it sends at every terms exchange, the columns its
metadata discloses (`termsStatingDeclaredPayloadSend`,
`packages/linkage-terms/src/metadata.ts`), whether its terms leave `payload.send`
unset or name other columns in it; a present `send` naming exactly those
columns, an explicit empty list included, is sent as authored. A count-only (`psi-c`) document and a party with `output.share_with_partner:
false` state nothing, since no payload moves to the partner under either. The
stated form is the one `validateCompatibility` compares and the agreed-terms
hash covers, so a verifier recomputing the hash from a configuration states it
from that configuration's metadata the same way, or, for a configuration with
no metadata block, from the input header the run inferred its metadata from
(`termsAsTheRunStatedThem`). The hash also resolves an unset `payload.receive`
to the partner's stated send set, the list the fill below records
([The agreed-terms hash](EXCHANGE_RECORD.md#the-agreed-terms-hash)).

A recurring run whose terms leave `payload.receive` unset, and whose partner
can send it payload (`payloadReceiveFillsOnFirstRun`,
`packages/linkage-terms/src/recurringTerms.ts`), fills the list from the
partner's stated `send` once the terms exchange's refusals have all passed --
the receipt bindings, the partner-certificate pin, the matching cardinality,
the count-only shape and the payload-disclosure directions -- and before the
bootstrap frame and any linkage key or payload row moves
(`onPayloadReceiveFilled`, `runExchange`). A run refused at the terms exchange
records nothing.

Where the partner's stated `send` names at least one column, a caller may
confirm the columns first
(`onPayloadReceiveFill`, `runExchange`). The confirmation runs after the terms
exchange and before the partner-certificate pin, so a decline records neither
the pin nor the fill, and the refusals listed above still apply after the
operator confirms. A decline sends the partner the abort reason
`PAYLOAD_RECEIVE_NOT_ACCEPTED_REASON`; the declining party sends none of its
linkage keys or payload rows and records no fill. The partner, which passed
the terms exchange before the confirmation began, may already have sent its
first-round blinded set, which discloses nothing about its records. A
confirmation that fails rather than answers sends a fixed reason naming this
party's own failure instead, so the partner does not read it as a decline.
The CLI confirms at a terminal and takes the columns without asking otherwise
([CLI.md](../CLI.md#your-partners-first-payload-columns)).

The application driving the exchange records the list in the document it runs
from: the CLI in its `alcove.yaml` (`persistFilledPayloadReceive`), the web
app in the saved recurring record. A failure to record it stops the run, with
an abort frame to the partner, before anything is disclosed. A one-off run
records nothing and leaves the direction lazy. The next run compares the
recorded list strictly, so a later change to either side's payload is a terms
mismatch at the handshake.

Only a run conducted from a recurring document fills: a CLI run from its
`alcove.yaml`, or a web managed run of a saved recurring exchange. An exchange
the web app conducts from the invitation flow does not fill, even when the
operator saves the record before that exchange ends; the saved record's first
managed run fills it.

An explicit `receive: []` states "receive nothing" and is not filled. A
document CLI writes for an exchange with the list unset says, where the key
would go, that the first run fills it (`annotateUnsetPayloadReceive`,
`packages/exchange-file/src/exchangeDocument.ts`), and the write that records the
list removes that comment.

## Terms-binding consent

One top-level key states a commitment about the partner's *terms* rather than
its payload: `expected_partner_deduplicate`, a sibling of `linkage_terms` and a
boolean. It records the [`deduplicate`](DEDUPLICATING_MATCHES.md#deduplicating-cardinalities-many-to-x-matching)
an accepted invitation declared for the *inviting* party's own side. It is
per-party and local -- never exchanged, cross-checked, or folded into the
agreed-terms hash -- and it is enforced at run time rather than merely recorded.

`runExchange` holds the value the partner presents at the terms exchange to it
(`assertPresentedDeduplicateMatchesInvitation`, `packages/exchange/src/internal/termsRefusals.ts`)
and aborts on a contradiction as an `InvitationTermDivergenceError` -- a
`ConnectionError` of kind `protocol`, CLI exit 76 -- before any key or payload
moves. The refusal is one-sided by construction: only the accepting party holds
the declaration.

Two states, not three: the empty case has no analogue here.

- **Absent** means no binding is enforced, not that only a file with nothing to
  bind reaches this state. It is the state of an exchange authored from two
  parties' own configuration files, where the differing pair is exactly what
  makes one of them the "many" side, and no acceptance ever had a value to
  record. Two further paths reach it despite an acceptance: the online-accept
  reuse branch warns and continues when persisting the declaration to an
  existing config fails ("...and to no value if it records none"), and a
  config written by a build predating the field has none to read back.
- **Present** binds strictly, `false` no less than `true`. A declared `false`
  against a presented `true` is the widening the record exists to refuse.

The field is distinct from `linkage_terms.deduplicate` beside it,
which is *this* party's own side: `deriveAcceptedLinkageTerms` takes an
acceptance's own value from the accepting party -- `false` where its seat offers
no control -- and retains nothing of the inviter's, so a run that read the
binding off its own terms would refuse the legitimate differing pair. The two are
read from separate keys and never derived from one another.

Every path that reaches an acceptance records it: the CLI's offline accept writes
it into the config it composes, the online accept includes it in the bootstrap's
config write and refreshes a reused config in place, the browser's managed
deposit persists it into the record's document, and a console acceptance runs
`alcove accept`, which writes it. `alcove terms apply` writes the `deduplicate`
a [terms update](#terms-update) states for its sender, in the same write that
adopts the update's terms. A later run restores it from the config
onto `prepared.expectedPartnerDeduplicate`. No mint path records it: an inviter
accepted no declaration.

## Terms update

A terms update is the artifact that changes an established partnership's linkage terms without a new invitation (`alcove terms update` mints it, `alcove terms apply` consumes it; operator behavior in [CLI.md](../CLI.md#changing-the-terms-of-an-established-partnership)). It is implemented in `packages/exchange-file/src/termsUpdate.ts`.

### Relation to the invitation token

The two artifacts state the sending party's terms the same way, and differ in what else they hold:

| | Invitation token | Terms update |
| --- | --- | --- |
| Linkage terms | the inviter's, validated by the same camelizing schema | the sender's, validated by the same schema |
| Shared secret | the setup secret | none |
| Connection endpoint | optional locator | none |
| Expiry | optional | none |
| Integrity | a 4-byte checksum against transcription errors only | HMAC-SHA-256 under a key derived from the shared secret |

A terms update therefore cannot establish or re-establish a partnership: without the secret its holder cannot authenticate a key exchange, and without an endpoint it names no rendezvous. It is not confidential in the way an invitation is. Its reader learns the linkage terms, the payload column names among them, not a credential.

The applying party derives its own terms from the update with `deriveAcceptedLinkageTerms`, exactly as an acceptance derives them from an invitation, with one difference: its own `deduplicate` is passed through from the configuration it already holds, where an acceptance takes `false`.

### Wire format

The encoded update is `BODY.MAC`, two base64url strings joined by `.`. Both are unpadded: the decoder refuses an update holding any `=` character as a `format` refusal, before it decodes either part:

- `BODY` encodes the UTF-8 bytes of a JSON object with the keys `kind` (the string `terms-update`), `version`, `partnership`, and `linkageTerms`, and optionally the informational block `about`. `version` is a decimal string, written at the lowest version the content needs under the same rule as the exchange file ([Writing at the lowest version](#writing-at-the-lowest-version)); this build reads `"1"` and `"2"` (`TERMS_UPDATE_VERSION_POLICY`). Version `"2"` is the version an update whose terms hold the `common_id` type is written at, a value every earlier build refuses; an update stating it under `"1"` is read too. A reader skips every member of `about`. Every other position is strict: any other key, at the top level or inside `linkageTerms`, is refused as made by a newer Alcove, naming the key, including the `disclosedPayloadColumns` an earlier build wrote.
- `MAC` encodes `HMAC-SHA-256(mac_key, BODY bytes)`, 32 bytes, computed over the exact bytes `BODY` encodes, so no canonical re-serialization is involved.

The whole string is bounded by the invitation's encoded-length bound (`MAX_ENCODED_INVITATION_LENGTH`), checked before any decoding.

Both derived values come from the decoded 32-byte shared secret, with the application HKDF (`hkdfDerive`: HKDF-SHA-256, zero salt) under labels in the [domain-separation label space](KEY_EXCHANGE.md#p-256-authenticated-key-exchange):

```
partnership = base64url(HKDF(secret, "alcove-terms-update-v2:partnership", 16))
mac_key     = HKDF(secret, "alcove-terms-update-v2:mac", 32)
```

The partnership identifier is a one-way function of the secret both parties hold, so neither needs anything beyond its key file to compute it, and it reveals nothing about the secret. It follows the secret: every rotation gives the partnership a new identifier, so an update made before an exchange no longer matches after it.

### Verification order

`decodeTermsUpdate` checks, in order, and refuses with `TermsUpdateRefusedError` naming the check:

1. **Format**: the length bound, the `BODY.MAC` shape, no `=` padding, base64url, and a 32-byte MAC.
2. **MAC**: the tag is recomputed over the body bytes and compared in constant time, before the body is validated or anything in it is returned. Where it fails, the body is read only far enough to find a `partnership` string: one that differs from the local identifier is refused as `partnership` (another partnership, or a secret replaced since), anything else as `authentication` (altered content).
3. **Schema**: the authenticated body is validated as above; a failure is refused as `format`. A body stating `kind` `terms-update` and a decimal `version` above the newest this build reads is refused before the schema, naming both versions and saying the update was made by a newer Alcove; a key outside the format is refused the same way, naming the key. Both readings are gated on the MAC having verified, so an unauthenticated body is never reported that way, and the MAC is computed over the received bytes before any of them is parsed. An authenticated body whose `partnership` differs from the local identifier is refused as `partnership`.

The CLI then refuses, before any display, an update whose terms name the applying party's own identity, since that is the applying party's own update.

### What applying writes

Applying rewrites `linkage_terms`, and `expected_partner_deduplicate` to the update's `deduplicate`, in one atomic write (`persistTermsUpdate`, `apps/cli/src/config/termsUpdate.ts`), after reading the edited document back through `parseExchangeSpec`; a document that would not load is refused and the file left unchanged. The columns this party receives are the update's `payload.send`, mirrored into `payload.receive` by `deriveAcceptedLinkageTerms`.

**The cleaning that stays.** An entry of this party's `standardization` stays as written only while the linkage field it names, its `output`, keeps its name and its type from the terms before to the terms after. The command line and the web app hold to this one rule (`cleaningKeptUnder`, `packages/standardization/src/cleaningUnderTerms.ts`), and differ in what they write for an entry that does not stay. The web app: [MANAGED_EXCHANGE_RUNS.md](MANAGED_EXCHANGE_RUNS.md#the-columns-a-terms-change-matches-on). In `alcove terms apply`, where the new terms' `linkageFields` or `linkageKeys` differ from the configuration's:

- **Replaced.** Where the new terms have the field and the configuration's `metadata` gives it a column, the entry becomes the built-in cleaning of the field's new type from that column ([DEFAULT_STANDARDIZATION.md](DEFAULT_STANDARDIZATION.md)). A date is read in the layout the `standardization` block already states for the column, and as `MM/DD/YYYY` where it states none.
- **Removed.** Any other entry that does not stay. Where no entry is left, the whole block is removed, so that the next run cleans each field by the defaults; an empty block would have it read every field as typed.
- **Nothing added.** A new field gets no entry. Where the block stays, the next run reads the field as typed, which [the field warnings](CLI_STDOUT_LINES.md#the-field-warnings) state.

These changes are part of the same write, and the checks above read the document as it then stands, so a field the new terms drop does not stop the update. Each has a sentence in [the summary](CLI_STDOUT_LINES.md#the-summary-of-a-terms-change), shown before the question, and a run such a change stops shows the same. Where the block stays, an entry to replace or remove that holds a YAML anchor or alias is refused. Where the whole block is removed, an anchor used only inside it goes with it, and the removal is refused only where the block itself is anchored or is an alias, or the rest of the file uses an anchor the block defines. A refusal names the line, and the file is left unchanged. The sentences and the field warnings describe the configuration as it was read before the question. An entry added to the file while the question is open is kept, and they do not take it into account.

`alcove terms update` changes no entry. It warns of each whose `steps` are the built-in cleaning of another type than its field's and not of its own (`fieldsCleanedAsAnotherType`, in the same module).

Minting an update states `payload.send` on the rule an invitation minted from the same configuration follows ([The send side is in the agreed terms](#the-send-side-is-in-the-agreed-terms)). Neither command writes the key file or any key of the connection block.

## Channel-binding semantics

An invitation may bind a connection endpoint (the credential-free
`ConnectionEndpoint` locator, `packages/exchange-file/src/invitation.ts`) so the
accepting party can reach the rendezvous without separate out-of-band setup. An
endpoint names exactly one channel, and the accepting party's tool must be able
to drive that channel. There is no cross-transport promise and no renegotiation:
what a build can drive is fixed at build time, and an endpoint it cannot drive is
refused rather than adapted.

The drivable set is not a property of "browser versus CLI" but of the tool and,
for the web application, its deployment profile:

- **CLI.** `sftp`, `filedrop`, and `webrtc`. `alcove accept` seeds the endpoint
  into the acceptor's connection through the single consumer
  `connectionFromEndpoint` (`apps/cli`), which also applies the mirror swap for a
  split-directory endpoint. A seeded `webrtc` connection holds the locator
  only; the accept path stamps `role: acceptor` onto it (`withWebRTCPeerRole`),
  and the channel needs the shared secret both parties derive their rendezvous
  ids from, so `alcove exchange` refuses a webrtc run that reaches it without a
  secret or without a stamped `role`.
- **Browser, hosted profile.** `webrtc`, and `sftp` through an SFTP relay. The
  web app runs no shared-folder exchange, so a `filedrop` endpoint is refused
  ([DESIGN.md](../DESIGN.md#web-application)).
- **Browser, console profile.** `webrtc`, `filedrop`, and `sftp`. The console
  build runs a file-sync exchange through its job API rather than in the page, so
  a file-sync endpoint is drivable there and is accepted.

Enforcement lives at the acceptor's accept path. In the browser,
`prepareAcceptedInvitation` (`apps/web/src/psi/acceptInvitation.ts`) admits an
endpoint only through `endpointDrivableHere(endpoint, profile)`, a switch over
the channel union that is exhaustive with no `default` -- so a newly added
channel fails to compile until it is classified, the allowlist
discipline rather than a blocklist that would admit an unvetted channel. A token
with no endpoint, or one this build cannot drive, throws before any
rendezvous is attempted. A token with no endpoint is refused with:

> This invitation does not include a connection endpoint this build can accept,
> so it cannot be run here.

The hosted profile refuses a `filedrop` endpoint with
`SharedFolderInvitationError`, and the accept page adds a link to the guides:

> This invitation is for a shared-folder exchange, which the web app does not
> run. Accept it in the Alcove console or on the command line, or ask your
> partner for a live (WebRTC) or SFTP invitation.

Because every failure path throws, a caller that only dials on success cannot
reach across transports.

The endpoint itself holds only a public locator (signaling URL, SFTP
host/port/path, or a file-drop directory / split pair) and never a credential;
the per-channel sub-schemas are `z.strictObject` and reject any field outside the
locator allowlist. The endpoint wire format is specified in
[INVITATION_TOKEN.md](INVITATION_TOKEN.md#connection-endpoint), and the
split-directory mirror swap in [FILE_SYNC_MODES.md](FILE_SYNC_MODES.md#split-inboundoutbound-directories).

## The secret's path

The shared secret rides only the invitation code. It never enters the exchange
file, and each party provisions its own `.alcove.key` from the code:

- **The file has no secret.** As above, a minted file has no
  `authentication` block, and `serializeExchangeDocument`
  (`packages/exchange-file/src/exchangeDocument.ts`) strips
  `shared_secret`/`expires` regardless, whether the caller is `saveConfig`
  (`apps/cli/src/config.ts`) or another writer. The 256-bit setup secret an
  invitation holds
  (`SHARED_SECRET_REGEX`: 43 base64url characters encoding 32 bytes,
  `packages/connection-settings/src/connection.ts`) is confidential and travels only on
  the encoded invitation code, over a trusted out-of-band channel.
- **The three provisioning paths.** Each that stores the invitation's secret
  stores its `expires` with it, so the invitation's bounded lifetime is
  enforced at exchange time on both sides:
  - **`alcove invite`.** Offline, it writes the inviter's key file: secret and
    expiry. Online, it writes the key file only at the terms exchange that
    follows the partner's handshake, once the terms are agreed on, holding the
    rotated token with no expiry.
  - **`alcove accept`.** An acceptance that writes a first key before any
    exchange writes the acceptor's copy, secret and expiry, to the key file or
    the configuration's `key_store`. The expiry is the invitation's as stated,
    whatever `authentication.token_max_age_days` a kept configuration sets. An
    online acceptance with no key stored, and one that runs a new configuration
    from the invitation's WebRTC endpoint, writes the rotated token at the terms
    exchange, as an online `invite` does, with an expiry only where a kept
    configuration sets `token_max_age_days`. An acceptance over a stored key
    replaces it, with the earlier of the invitation's expiry and the
    `token_max_age_days` bound.
  - **`alcove exchange --invitation CODE`.** It provisions the key file for the
    party that composed the exchange in the web app and downloaded a
    secret-free config, writing the inviter-side copy: secret and expiry, as
    `alcove invite` does.

### The key file schema

`KeyFileSchema` and `serializeKeyFile` (`packages/session/src/keyFile.ts`) define the `.alcove.key` fields for every reader and writer: the CLI, the console's check of a mounted key file, and the web application's import and command-line export. The serializer writes the format version first, then the known fields, as pretty-printed JSON with a trailing newline. It writes the lowest version the content needs: `"version": 2` (`KEY_FILE_FORMAT_VERSION`) for a file that holds `invitationVerifier`, and `"version": 1` for any other. Version 1 includes every field this section describes except `invitationVerifier`, which version 2 adds ([The invitation verifier](#the-invitation-verifier)). A reader takes a file without `version` as version 1.

A reader migrates a key file of an earlier version into memory through the steps of `KEY_FILE_MIGRATIONS`, and the file is written at the version its content needs only at its next write: a rotation, or a run's own marker writes. Loading never rewrites it. A failed migration is refused and the file is unchanged. The refusal of an `--invitation` over a key file already there and the web application's import name the version and its cause, never a value; the CLI's read states that the file is not a key file this version reads (`malformed`) and names neither. The step from version 1 to version 2 changes nothing, since the field version 2 adds is optional. A reader also takes `invitationVerifier` in a file stating version 1.

A reader refuses a `version` above 2, and a field it does not know, as written by a newer Alcove. The CLI's read states that a newer version wrote the file and names neither (the `key-file-unusable` cause, [CLI_EVENTS.md](CLI_EVENTS.md#the-failure-cause)). Its read of a key stored in Vault states the same of the key in the secret, of a malformed one that it is not a key file this version reads, and of a `key_file` field that does not parse that it is not JSON. The refusal of an `--invitation` over a key file already there and the web application's import name the version or the field and never a value, and a field name containing a secret-shaped run of base64url characters is replaced by a placeholder. A field it does not know inside a rotation history entry is named under the same rule. The rule matches an unbroken run of 32 or more base64url characters only, so a field name holding a secret broken up by other characters is shown as the file spells it, cut to the display length. The console's check of a mounted key file states a fixed reason and remedy for either, and nothing read from the file. The parse result holds the fields without `version`. The web application's import keeps some known fields only, and its notice names each known field it did not keep except `invitationVerifier`, under the same naming rule.

### The rotation-in-flight marker

The key file holds a third, optional field beside `sharedSecret` and `expires`:
`rotationInFlightSince`, an ISO 8601 UTC instant. It records a key exchange
that began and has not saved its rotated secret.

- **Write order.** `runProtocol` (`apps/cli/src/protocol.ts`) writes it through
  `markRotationInFlight` (`apps/cli/src/keyFile.ts`) after the transport to the
  partner is open and before the key exchange starts, under the same
  owner-only, atomic-rename write as the rotation itself, and only when the run
  is the responder: the initiator stores the next secret first, so only the
  responder can be left behind
  ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-at-the-terms-exchange)). The
  rotated-secret write the terms exchange makes (`buildRotatedKeyFile`) holds
  no marker, so the one atomic write that stores the new secret removes it. A
  marker already present keeps its first instant, and stays until a recorded
  outcome supersedes it, whichever role this run takes. A write that fails
  stops the run before the key exchange, with the shared secret unchanged; the
  file may still hold the marker, since the write renames into place before it
  flushes the directory.
- **What supersedes it.** A recorded outcome supersedes the marker: a key
  exchange that fails closed (a `"security"`-kind `ConnectionError`, except an
  SFTP server's refused host key, which says nothing of the secret) removes
  it through the same write before the run reports that failure, and so does
  a run that completed its key exchange and ended at the terms exchange with
  neither side able to have stored the next secret -- before the responder
  sent terms message 2, or on the initiator's abort in place of `proceed`,
  which the initiator sends before any store. A crash, or a run that ends
  before its key exchange completes or after terms message 2 on anything but
  that abort, leaves it.
- **Where it is not written.** It is written only over a key file holding the
  secret the run authenticates with, so the online `invite` and `accept`,
  whose key file is written at the terms exchange, write none.
- **What it means.** A key file still holding it at the next run records a run
  that stopped, as the responder, between the start of its key exchange and its
  save: the partner, which stores first, may have saved a secret this file does
  not hold.
  `alcove exchange` states that at load, as information naming the instant,
  the authentication failure and no-show it predicts, and the recovery to
  read before asking for a new invitation. It is evidence for the benign desync
  reading only beside the authentication failure or no-show it predicts, and
  it changes no exit code and refuses nothing.
- **What it does not change.** The marker holds an instant only, and the
  handshake does not read it. A responder's file holds no previous secret
  beside it, since only the initiator's store keeps one ([The previous
  secret and the rotation history](#the-previous-secret-and-the-rotation-history)).
- **Across applications.** The console's check of a mounted key file admits
  the field, and the CLI run it starts reads the marker as above. A key file
  imported into a managed exchange beside an `alcove.yaml` is admitted and its
  marker dropped, since an import is read through the import marker instead
  (see [MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md#the-rotation-in-flight-marker)).
  A key file the web application writes holds no marker.

### The pending relay registration

The key file holds a fourth, optional field: `relayRegistrationPendingSince`,
an ISO 8601 UTC instant. It records that the secret the file holds has not
been confirmed at the relay registrar a run registers at
([RELAY_CREDENTIALS.md, Registering the rotated relay key](RELAY_CREDENTIALS.md#registering-the-rotated-relay-key)).

- **Write order.** A run that registers its relay key stores it in the
  rotation write itself (`authenticateRun` in `apps/cli/src/protocol.ts`), so
  no moment exists at which the file holds the rotated secret without it. A
  registration the registrar confirms removes it through
  `clearRelayRegistrationPending` (`apps/cli/src/keyFile.ts`), under the same
  owner-only, atomic-rename write; so does `alcove relay enroll`.
- **What it holds.** An instant only. Every key derived from either secret
  stays out of the file, and so does the pre-rotation secret, except as the
  initiator's `previousSharedSecret` ([The previous secret and the rotation
  history](#the-previous-secret-and-the-rotation-history)).
- **What it means.** A key file still holding it at the next run records a
  registration that run confirms before it dials, signed under the relay key
  of `previousSharedSecret` while the file holds one and under the current
  key otherwise; a refusal there ends the run with exit 77 and the
  re-enrollment step, with the secret unchanged.
- **What supersedes it.** A run that does not register -- its connection names
  no registrar -- leaves the field, and its own rotation write, which stores
  none, drops it.
- **Across applications.** The console's check of a mounted key file
  validates the field as the command line does, so it reads the file and
  refuses one whose field is not an ISO 8601 instant. The web application's
  import of a command-line key file carries the field onto the managed record
  it installs, so that exchange's first browser run retries the registration,
  and its command-line export writes the field from a record's own pending
  registration, so the first command-line run retries it
  ([MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)).

### The previous secret and the rotation history

The key file schema admits three more optional fields, for the handshake's
previous secret and rotation history
([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-previous-secret)):

- **`previousSharedSecret`**: the secret a rotation this side stored as the
  initiator replaced, in the `sharedSecret` format, kept until the partner's
  first frame after the terms exchange shows it stored the same next secret.
- **`previousExpires`**: the ISO 8601 `expires` that secret had as the current
  one.
- **`rotationHistory`**: the history verifiers of the secrets the file retired,
  newest first, each an object holding `verifier`, 32 bytes as 43 base64url
  characters, and that secret's optional `expires`. An entry holding any other
  field is refused.

A file whose field breaks its format is refused at load, as a malformed
`expires` is. `alcove exchange` passes the handshake the previous secret and
history it read, and the rotation write (`rotationWriteContents` in
`apps/cli/src/keyFile.ts`) sets them:

- **The previous secret.** The initiator's write keeps the secret its
  handshake used, with that secret's `expires`, as `previousSharedSecret` and
  `previousExpires`; the responder's write holds neither. Once the responder's
  confirmation arrives, `dropPreviousSecret` removes both through the same
  owner-only, atomic-rename write. A failed removal leaves the exit code
  alone: the run completes and raises the `previousSecretKept` warning
  ([CLI_EVENTS.md](CLI_EVENTS.md#warning-sources)), the file still holding
  them unless the failure was the directory flush after the rename, which
  leaves them removed. An online `invite` or `accept`
  run that initiates keeps the invitation's secret this way.
- **The history.** Each rotation write adds the verifier of the secret the
  file held as current at the start of the run, with its `expires`, at the
  front, unless the handshake used the previous secret, whose verifier the
  history already holds. A write keeps at most 64 entries and drops expired
  ones from the oldest end only, since the handshake counts rotations by an
  entry's position. A reader takes a longer list whole, and the key exchange
  uses its 64 newest entries; the next rotation write keeps 64.
- **A new invitation.** A key file written from an invitation holds neither
  field.
- **Over WebRTC.** A webrtc acceptor's run from a file holding a
  `previousSharedSecret` that has not expired also waits for its partner at
  the rendezvous ids that secret derives
  ([KEY_EXCHANGE.md](KEY_EXCHANGE.md#webrtc-rendezvous-peer-id-derivation)); an
  inviter's run waits at the current secret's ids alone.

The web application keeps a rotation history and a previous secret on its
managed record, and moves only the history between the two: its import of a
command-line key file reads `rotationHistory` onto the record and names
`previousSharedSecret` and `previousExpires` among the fields it drops, and its
command-line export writes the record's history as the key file's
`rotationHistory`
([MANAGED_EXCHANGE_CUSTODY.md](MANAGED_EXCHANGE_CUSTODY.md#what-the-exports-write)).

### The invitation verifier

The key file schema admits one more optional field, `invitationVerifier`: the
history verifier
([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#the-rotation-history))
of the secret of the invitation the key was provisioned from, 32 bytes as 43
base64url characters. It records which invitation the key came from, so a
retry of `exchange --invitation` can run from the key an earlier run stored.

- **Written.** Every command-line write of a key from an invitation sets it:
  `exchange --invitation`, an offline `invite` or `accept`, and the rotation
  write of an online `invite` or `accept`, from the invitation's secret.
- **Kept.** The rotation write (`rotationWriteContents`) keeps the value the
  file held at the start of the run, and each marker, confirmation and
  registration write keeps the rest of the file as it is.
- **Replaced.** `alcove accept` taking a new invitation into a kept
  configuration (`takenKeyContents` in `apps/cli/src/keptConfigurationTake.ts`)
  sets it to the new invitation's verifier.
- **Absent.** A key file written before version 2, by a quick exchange's
  `--save`, or by the web application's command-line export holds none.
- **Read as the first run.** While the stored `sharedSecret` is the one
  `invitationVerifier` is the verifier of, no exchange under the invitation
  has agreed its terms: a rotated secret is stored only after that. `alcove
  exchange` and `alcove terms apply` then word a difference in the partner's
  columns as no change, and the step `alcove exchange` states after a
  partner's refusal over unsent columns speaks of the invitation
  (`termsStandingOf` in `apps/cli/src/termsStanding.ts`). A key holding none is
  taken as a later run's. Only the wording depends on it.
- **Read when the partner's copy is behind.** It decides whether that failure
  names a partner that started again with the invitation
  ([SHARED_SECRET_ROTATION.md](SHARED_SECRET_ROTATION.md#what-the-current-side-says)).
  Only the wording depends on it here too.

A served build that reads only version 1 refuses a key file that holds the
field, by its version, so a return to such a build needs a new invitation; it
reads every other key file this build writes. The web application's import
drops `invitationVerifier` and does not name it among the fields it did not
import.

### `exchange --invitation` fail-closed ordering

`keyFileFromInvitation` and `saveInvitedKeyFile` (`apps/cli/src/keyFile.ts`)
are the ordering authority for that path, and it is fail-closed at each step:

1. **Decode before the partner is contacted or anything is written.** The code
   is decoded and checked for checksum and schema (`readInvitation`), so a
   malformed code raises its `UsageError` with nothing written and no
   connection to the partner attempted. The key store opens first, and a Vault
   store signs in as it opens, so that sign-in precedes the decode.
2. **Compare with a stored key.** Where the key store holds a key, nothing is
   ever written over it. A key whose `invitationVerifier` is the verifier of
   the decoded secret, compared in constant time over the 32 derived bytes
   (`isHistoryVerifierOf` in `packages/session/src/rotationHistory.ts`), is the
   key this invitation provided: the run states that it uses the key already
   saved, then runs from the stored key and configuration as a run without
   `--invitation` does, and takes nothing else from the invitation, its
   expiry included. So is a key with no `invitationVerifier` whose
   `sharedSecret` is the decoded secret, compared the same way through the
   verifier of the stored secret. Any other stored key is a `UsageError`
   (exit 64) stating that it came from a different invitation, or that it
   records no invitation and holds another secret, so the run cannot
   tell, and naming `alcove accept` and a run without `--invitation`. An
   entry at the key path that is not a key file the run can read, such as a
   link to a missing file, is a `UsageError` (exit 64) that says so, and
   nothing is written. Its remedy follows the state: to fix the entry or, if
   no exchange has run with the invitation yet, to move it aside, and run the
   same command again, for an entry that is not a key file (a directory, a
   link to a missing file or back to itself, a file that is not valid JSON or
   holds a malformed field); the key file's own remedy, to use the Alcove
   version that wrote it, for a newer format; to make the key file readable by
   the account the run uses and run the same command again, never to remove
   it, for a permission error; and to make its folder reachable again, for any
   other failure of the read.
3. **Check the expiry and the settings before a write.** Where the store holds
   no key, an expired code, or one holding a setting no exchange can use or a
   character its connection endpoint may not hold
   ([INVITATION_TOKEN.md](INVITATION_TOKEN.md#accepting)), raises its
   `UsageError` with nothing written.
4. **Run on the decoded key, then write it.** The decoded shared secret and
   expiry are held in memory, and the run takes them in place of the key file
   it would otherwise read. The key file is written (the token's shared secret
   and expiry) only once every check the CLI makes before connecting has
   passed, just before the run first contacts the network: after the
   configuration load, the dataset preparation, the signing identity load, the
   run's local pre-flight, and the wake call's own validation, and before the
   wake call, the host-key probe, or the dial. A run refused before then leaves
   no key file. The write is an exclusive create, so a key saved meanwhile is
   refused rather than overwritten, with a message saying it was saved after
   the check and to run the same command again. Once the write succeeds the
   run states where it saved the key, so a run failing after it tells the
   operator a retry runs from that key. The written key file holds the
   invitation verifier.
   Among those checks, after the signing identity load, the run checks the
   decoded invitation against the configuration
   (`apps/cli/src/invitationProvisioning.ts`): its terms, and the partner's
   signing fingerprint it states
   ([INVITATION_TOKEN.md](INVITATION_TOKEN.md#the-inviters-signing-fingerprint)).
   Where the run records that fingerprint, it writes
   `signing.partner_fingerprint` immediately before the key file, so a run
   refused before then leaves neither.
   Limits: an SFTP private key the transport cannot parse is refused only at
   the dial, after the key file is written. On a volume where a hard link works
   and a rename does not, the run is refused after the key file is written too,
   since this check tests only the hard link. A run refused before the write can
   still leave the key file's parent directory and the output folder, with any
   missing folder above them, which the pre-flight created.
   The `--invitation` value is never `@`-resolved into `argv`; its `@`-file form
   (`--invitation "@code.txt"`) is read at decode time, keeping the code out of
   shell history and the process argument list.

The owner-only on-disk write discipline the key file is written under -- the
POSIX exclusive-create, atomic-rename, and `fsync` durability that keeps a
freshly written or rotated token from being lost or world-readable -- is
specified once in [CREDENTIAL_STORAGE.md](CREDENTIAL_STORAGE.md) and is not
repeated here. The secret rotation the key file undergoes after each successful
handshake is covered in
[SECURITY_DESIGN.md](../SECURITY_DESIGN.md#recurring-exchange-authentication).
