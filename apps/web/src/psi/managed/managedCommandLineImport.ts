/**
 * Reading a command-line `alcove.yaml` back into this browser: on its own as a
 * CONFIGURATION-ONLY managed exchange, the settings to edit and export again
 * with no secret and no run here, or with the `.alcove.key` beside it as a
 * runnable one (docs/MANAGED_EXCHANGE.md, "Bringing a command-line
 * configuration back"; docs/spec/MANAGED_EXCHANGE_RECORD.md, "The
 * configuration-only record" and "Importing the key file beside a
 * configuration").
 *
 * The file is untrusted structured input and is read exactly as the artifact's
 * embedded document is: the shared sensitive-YAML chokepoint (bounded parse,
 * errors naming the path and a syntax error's position), then the shared
 * `@alcove/exchange-file` schema. What reaches storage is the schema's own
 * parse result with two fields taken out of it. The schema does not name the
 * keys under `about` and `connection.provider_options`, so those reach the
 * record as written, but for the `provider_options` values refused below.
 *
 * A document that schema refuses is refused in this app's own words, naming the
 * fields as the file spells them: the operator writes this file by hand, so what
 * stops it is a line they can fix.
 *
 * Some fields of the document are LOCAL fields of the record rather than
 * document fields, and each is read out of the document and dropped from it --
 * the ones the export injects on the way out ({@link ./managedCronExport.ts}),
 * so an unedited import and re-export yield the same document. A webrtc
 * `connection.allowed_relays` is not one of them: it stays in the stored
 * document, the record's own allowed relays, and the export writes it back as
 * read, an empty list included.
 *
 * - A webrtc `connection.role` becomes the record's `side`. The document a
 *   stored record holds has none (docs/spec/MANAGED_EXCHANGE_RECORD.md, "Role: a
 *   local `side` field, not the document"), and a webrtc file without one is
 *   refused: the CLI itself refuses to run a webrtc connection that names no
 *   role. The sftp and filedrop connections have no `role` in the shared schema,
 *   so a configuration on either has no side.
 * - `authentication.token_max_age_days` becomes the record's `tokenMaxAgeDays`.
 *   A stored document holds no `authentication` block at all, so the block is
 *   read for that one policy and dropped.
 * - A webrtc `connection.relay_registrar` becomes the record's
 *   `relayRegistrar`, on a pair import only: a configuration-only record
 *   registers nothing, so it is left out of a file imported alone, and named.
 * - A webrtc connection's `turn`, `stun`, and `websocket_relay` become the
 *   record's own relay, on a pair import only. A configuration-only record
 *   holds no own relay, so they stay in its document, and its export writes
 *   them back.
 *
 * A configuration on any channel imports, and so does one stating a part this
 * app cannot run -- a `signing` block asking for a receipt, held unchanged for
 * the file Alcove runs, every `@` in it as the text the file wrote. A block
 * whose mode is `none` asks for none and is held the same way on a record
 * that runs here. Imported alone, a block asking for a receipt makes the
 * record a configuration only, which the record's own shape keeps from every
 * run (docs/spec/MANAGED_EXCHANGE_RECORD.md, "The configuration-only record").
 * Imported with its key file, a `certificate` block runs here with the browser
 * signing identity the operator chooses for it, whose certificate names the
 * configuration's own party.
 *
 * Three levels are guarded against an extra key: the top-level document, the
 * connection, and connection.server (the bespoke allowlist below, since the
 * shared schema's own server blocks are not strict). Below those levels, an
 * unknown key is refused by the shared schema's unread-key comparison. The
 * document may hold only what the app itself composes, and the connection what
 * a configuration on its channel holds ({@link ./managedCommandLineDocument.ts}):
 * a credential-free locator on webrtc, with its allowed relays and
 * `options`, and on filedrop, and the
 * whole connection on sftp, of which a run here reads the server and the
 * `options`, `peer_id` among them. A `turn` entry with a fixed sign-in is left
 * out and named ({@link relaySettingsUsedHere}), and a relay url that may hold
 * a credential is refused. An sftp credential is held as an `@path`
 * reference and refused as a literal value, in the listed settings alone
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, "The connection block: credential-free
 * by composition"). A shared secret in the file is
 * refused on the same terms: a secret comes in only from the key file, which
 * the configuration's schema parse never sees.
 */

import { ZodError } from "zod";

import {
  KeyFileSchema,
  MAX_KEY_FILE_BYTES,
  keyFileRefusedAsNewer,
  keyFileUnreadFieldNames,
} from "@alcove/session/keyFile";
import {
  MAX_RELAY_LOCATOR_URLS,
  isTurnProviderEntry,
  relayUrlMayHoldCredential,
  stunEntryWrittenIndexes,
  turnEntryWrittenIndexes,
  turnServerEntries,
} from "@alcove/connection-settings/connection";
import {
  allowedValueSentences,
  documentValueAt,
  namedFieldList,
  refusedDocumentFields,
  relayUrlRefusalSentences,
  spaceAfterColonSentences,
} from "@alcove/exchange-file/exchangeDocumentRefusal";
import {
  exchangeFileRefusedAsNewer,
  parseExchangeSpec,
  possiblyNewerSettingIssues,
} from "@alcove/exchange-file/exchangeSpec";
import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import { ROTATION_HISTORY_MAX_ENTRIES } from "@alcove/session/rotationHistory";
import { isBareSftpHost } from "@alcove/connection-settings/sftpUrl";
import { providerTurnEntryToMint } from "@alcove/relay/turnProvider";

import {
  MAX_RELAY_URLS,
  OwnRelaySchema,
  parseRelayUrlLines,
} from "../transport/ownRelaySetting";
import {
  NO_SIGNING_IDENTITY,
  channelThisAppDoesNotRun,
  documentPartsThisAppDoesNotRun,
  runnableManagedExchangeOrRefuse,
} from "./managedExchangeRecord";
import {
  backupConnectionFieldsNotHeld,
  connectionFieldsNotHeld,
  fieldsOutsideComposableDocument,
  literalCredentialFields,
  providerOptionsNotPlain,
  relayListsNotHeld,
  serverFieldsNotHeld,
} from "./managedCommandLineDocument";
import { buildManagedExchangeRecord } from "./managedRecordBuild";

import type {
  ConnectionConfig,
  RelayRegistrar,
  SFTPConnectionConfig,
  TurnEntry,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  ManagedElsewhereChannel,
  ManagedExchangeKeyFields,
  ManagedExchangeRecord,
  ManagedExchangeSide,
  ManagedSigningIdentityField,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { KeyFile } from "@alcove/session/keyFile";
import type { NewManagedExchange } from "./managedRecordBuild";
import type { OwnRelay } from "../transport/ownRelaySetting";
import type { z } from "zod";

/** Upper bound, in bytes, on a key file this app will read, applied before the
 * sensitive parse's own structural bound. The file holds two secrets, a few
 * instants, and at most {@link ROTATION_HISTORY_MAX_ENTRIES} history entries,
 * so anything larger is not the file the operator meant to choose. */
export const MAX_KEY_FILE_IMPORT_BYTES = MAX_KEY_FILE_BYTES;

/** The key-file fields an import reads. A previous secret is not one, so the
 * import names it among the fields it drops. */
const KEY_FILE_FIELDS_IMPORTED: ReadonlySet<string> = new Set([
  "sharedSecret",
  "expires",
  "rotationInFlightSince",
  "relayRegistrationPendingSince",
  "rotationHistory",
] satisfies Array<keyof ManagedExchangeKeyFields>);

/** The key-file fields an import neither reads nor names: the command line's
 * record of which invitation a key came from, which the operator never sees. */
const KEY_FILE_FIELDS_DROPPED_UNNAMED: ReadonlyArray<string> = [
  "invitationVerifier",
];

const KEY_FILE_FIELDS_NOT_NAMED: ReadonlySet<string> = new Set([
  ...KEY_FILE_FIELDS_IMPORTED,
  ...KEY_FILE_FIELDS_DROPPED_UNNAMED,
]);

/** The label a file-name-free import starts the record at. The operator names
 * the exchange in the settings editor; an empty label is what every surface
 * already renders as an unnamed exchange. */
const IMPORTED_CONFIGURATION_LABEL = "";

/**
 * Raised when a file is not a configuration this app takes: a document off the
 * exchange-file schema, or one that parses and holds what this app cannot keep --
 * a field outside what it composes, or a secret it does not import. Its message
 * is shown to the operator, so it states what the file holds and what to do
 * about it, and it names FIELD NAMES only -- a field's value is the credential.
 */
export class ManagedConfigurationRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedConfigurationRefusedError";
  }
}

/** The sections every configuration has. A file with none of them is a file
 * of another kind, with no line to fix. */
const REQUIRED_SECTIONS = [
  "connection",
  "linkageTerms",
] as const satisfies ReadonlyArray<keyof ExchangeSpec>;

/**
 * What a schema refusal tells the operator: which lines of their own file to
 * fix. Only field names ({@link refusedDocumentFields}) and the schema's own
 * values for them ({@link allowedValueSentences}) are named -- never a Zod issue
 * message, which a built-in Zod code can compose out of the offending value, but
 * the relay url rule's refusal ({@link relayUrlRefusalSentences}). A file from a
 * newer Alcove has no line to fix, so it is answered with a page reload.
 */
function schemaRefusal(
  error: ZodError,
  document: unknown,
): ManagedConfigurationRefusedError {
  if (exchangeFileRefusedAsNewer(error))
    return new ManagedConfigurationRefusedError(
      "This configuration was made by a newer version of Alcove than this " +
        "page. Reload this page and import it again.",
    );
  const fields = refusedDocumentFields(error, document);
  if (
    fields.length === 0 ||
    REQUIRED_SECTIONS.every(
      (section) => documentValueAt(document, [section]) === undefined,
    )
  )
    return new ManagedConfigurationRefusedError(
      "This file is not an Alcove exchange configuration. Check that you " +
        "chose the alcove.yaml this exchange runs under, and import it again.",
    );
  const possiblyNewer = refusedDocumentFields(
    new ZodError(possiblyNewerSettingIssues(error.issues)),
    document,
  );
  const toFix = fields.filter((field) => !possiblyNewer.includes(field));
  return new ManagedConfigurationRefusedError(
    [
      ...(toFix.length > 0
        ? [
            "This file is not a valid Alcove configuration. " +
              (toFix.length === 1 ? "Fix this setting" : "Fix these settings") +
              " in the file and import it again: " +
              namedFieldList(toFix) +
              ".",
          ]
        : []),
      ...spaceAfterColonSentences(error),
      ...allowedValueSentences(error),
      ...relayUrlRefusalSentences(error),
      ...(possiblyNewer.length > 0
        ? [possiblyNewerSettingsSentence(possiblyNewer)]
        : []),
    ].join(" "),
  );
}

/** What a refusal says of settings this build does not read, which a newer
 * Alcove may have written or the operator may have misspelled. */
function possiblyNewerSettingsSentence(fields: ReadonlyArray<string>): string {
  const one = fields.length === 1;
  return (
    `This configuration has ${one ? "a setting" : "settings"} this app does ` +
    "not recognize, possibly from a newer version of Alcove: " +
    namedFieldList(fields) +
    ". Reload this page and import it again. If it is refused again, check " +
    `the spelling of ${one ? "that setting" : "those settings"} in the file.`
  );
}

/**
 * The refusal of a command-line file whose connection holds the named
 * settings this app does not keep.
 */
function connectionNotHeldRefusal(
  outside: ReadonlyArray<string>,
): ManagedConfigurationRefusedError {
  return new ManagedConfigurationRefusedError(
    "This configuration's connection holds settings this app does not " +
      "keep - a credential, or an address or file the command line would " +
      "open. Remove these lines from the connection and import it again: " +
      outside.join(", ") +
      ". The configuration this app hands back leaves them out, so add " +
      "them back to that file before you run it.",
  );
}

/**
 * The document the shared exchange-file schema reads out of a command-line
 * file, refusing in this app's own words rather than raising the schema's
 * {@link ZodError}: the file is in front of the operator, who edits it by hand,
 * so a field it refuses is a line they can fix. The backup artifact's schema
 * failures keep the {@link ZodError} they raise -- that file is written by this
 * app, and a refusal there is a version difference rather than a typo.
 */
function importedDocument(raw: unknown): ExchangeSpec {
  try {
    return parseExchangeSpec(raw);
  } catch (error) {
    if (error instanceof ZodError) throw schemaRefusal(error, raw);
    throw error;
  }
}

/**
 * Where a refused document came from, which decides where a refusal tells the
 * operator to fix it: a command-line `alcove.yaml` is edited line by line, a
 * backup file holds its configuration as text inside the JSON.
 */
type RefusedDocumentSource = "command line" | "backup";

/**
 * Refuse a document with a value {@link providerOptionsNotPlain} names. Reads
 * `raw`, the document before the schema parse, so a whole `provider_options`
 * that is one is refused in these words rather than the schema's.
 *
 * @throws {ManagedConfigurationRefusedError} naming the refused settings.
 */
export function refuseProviderOptionsNotPlain(
  raw: unknown,
  source: RefusedDocumentSource,
): void {
  const fields = providerOptionsNotPlain({
    channel: documentValueAt(raw, ["connection", "channel"]),
    providerOptions: documentValueAt(raw, ["connection", "providerOptions"]),
  });
  if (fields.length === 0) return;
  throw new ManagedConfigurationRefusedError(
    `${source === "backup" ? "This backup's" : "This"} configuration holds ` +
      "an ordered map or a set (!!omap or !!set), which this app does not " +
      `keep: ${fields.join(", ")}. Write each as a plain map or list ` +
      (source === "backup"
        ? "in the configuration inside the backup file and import it again."
        : "and import it again."),
  );
}

/**
 * Narrow the document's connection to what a configuration on its channel
 * holds, or refuse. A hard refusal: a field outside it is a credential or a
 * path this app would store and hand back to the command line, and a literal
 * credential is a secret this app does not store.
 *
 * The `server` block is measured on the file's own object as well as on the
 * parsed connection: the shared schema's server blocks are not strict, so a key
 * outside one is stripped by the parse and would reach no allowlist at all.
 */
function importedConnection(
  document: ExchangeSpec,
  raw: unknown,
  source: RefusedDocumentSource,
): ConnectionConfig {
  const connection = document.connection;
  const outside = [
    ...new Set([
      ...(source === "backup"
        ? backupConnectionFieldsNotHeld(connection)
        : connectionFieldsNotHeld(
            withoutLocalConnectionFields(connection, false),
          )),
      ...serverFieldsNotHeld(
        connection.channel,
        documentValueAt(raw, ["connection", "server"]),
      ),
    ]),
  ].sort();
  if (outside.length > 0 && source === "backup")
    throw new ManagedConfigurationRefusedError(
      "This backup's configuration holds settings this app does not keep " +
        "- a credential, or an address or file the command line would " +
        "open: " +
        outside.join(", ") +
        ". Remove them from the configuration inside the backup file and " +
        "import it again.",
    );
  if (outside.length > 0) throw connectionNotHeldRefusal(outside);
  const literal = literalCredentialFields(connection);
  if (literal.length > 0 && source === "backup")
    throw new ManagedConfigurationRefusedError(
      "This backup's configuration writes a credential into the file " +
        "itself: " +
        literal.join(", ") +
        ". This app does not store a credential. Remove it from the " +
        "configuration inside the backup file and import it again.",
    );
  if (literal.length > 0)
    throw new ManagedConfigurationRefusedError(
      "This configuration writes a credential into the file itself: " +
        literal.join(", ") +
        ". This app does not store a credential. Put each in a file of its " +
        "own, write the setting as @ followed by that file's path, and " +
        "import it again.",
    );
  return connection;
}

/** The connection without the fields an import takes out of it: the webrtc
 * `role` and relay registrar, and, unless `keepsRelay`, the relay addresses a
 * pair import takes into the record's own relay ({@link importedOwnRelay}).
 * No other channel has any of them. */
function withoutLocalConnectionFields(
  connection: ConnectionConfig,
  keepsRelay: boolean,
): ConnectionConfig {
  if (connection.channel !== "webrtc") return connection;
  const { role: _role, relayRegistrar: _relayRegistrar, ...held } = connection;
  if (keepsRelay) return held;
  const {
    turn: _turn,
    stun: _stun,
    websocketRelay: _websocket,
    ...rest
  } = held;
  return rest;
}

/** A relay setting a configuration states that this app cannot use, which an
 * import leaves out. It holds no value the file states: `entry` is the 1-based
 * place in the file's `connection.turn`. */
export type ManagedSettingLeftOut =
  | { kind: "turn-fixed-sign-in"; entry: number }
  | { kind: "turn-provider-without-key-file"; entry: number }
  | { kind: "relay-registrar-without-key-file" };

/** A connection without the relay settings this app cannot use, and what was
 * taken out of it. */
interface RelaySettingsUsedHere {
  connection: ConnectionConfig;
  settingsLeftOut: Array<ManagedSettingLeftOut>;
}

/** Whether a `turn` entry signs in with a username and credential of its own. */
function hasFixedSignIn(entry: TurnEntry): boolean {
  return (
    !isTurnProviderEntry(entry) &&
    (entry.username !== undefined || entry.credential !== undefined)
  );
}

/** The relay list `raw`, the document as the file holds it, writes under
 * `connection`, which a refusal or a left-out setting counts entries in. */
function writtenRelayList(
  raw: unknown,
  ...path: Array<string>
): Array<unknown> {
  const written = documentValueAt(raw, ["connection", ...path]);
  return Array.isArray(written) ? written : [];
}

/**
 * `connection` without each `turn` entry that has a fixed sign-in, since a run
 * here makes a relay's sign-in from the shared secret, and, where the file is
 * imported `alone`, without its provider entries and relay registrar, which
 * only a record that runs here holds. `raw` is the document as the file holds
 * it, which a left-out entry's place is counted in.
 */
function relaySettingsUsedHere(
  connection: ConnectionConfig,
  raw: unknown,
  alone: boolean,
): RelaySettingsUsedHere {
  if (connection.channel !== "webrtc")
    return { connection, settingsLeftOut: [] };
  const { turn = [], relayRegistrar, ...rest } = connection;
  const writtenIndexes = turnEntryWrittenIndexes(writtenRelayList(raw, "turn"));
  const kept: Array<TurnEntry> = [];
  const leftOut = new Map<number, ManagedSettingLeftOut>();
  turn.forEach((turnEntry, index) => {
    const entry = (writtenIndexes[index] ?? index) + 1;
    if (hasFixedSignIn(turnEntry))
      leftOut.set(entry, { kind: "turn-fixed-sign-in", entry });
    else if (alone && isTurnProviderEntry(turnEntry))
      leftOut.set(entry, { kind: "turn-provider-without-key-file", entry });
    else kept.push(turnEntry);
  });
  const registrarLeftOut = alone && relayRegistrar !== undefined;
  return {
    connection: {
      ...rest,
      ...(kept.length > 0 && { turn: kept }),
      ...(relayRegistrar !== undefined &&
        !registrarLeftOut && { relayRegistrar }),
    },
    settingsLeftOut: [
      ...leftOut.values(),
      ...(registrarLeftOut
        ? [{ kind: "relay-registrar-without-key-file" } as const]
        : []),
    ],
  };
}

/** A list of relay urls a configuration names: the setting as the file spells
 * it, and how many urls it takes. */
interface RelayUrlList {
  setting: string;
  kind: "turn" | "stun";
  urls: ReadonlyArray<string>;
  /** For each url, the 1-based place of its entry in the file's list. */
  entries: ReadonlyArray<number>;
  limit: number;
}

/** The TURN and STUN url lists of the file's own relays and of its partner's
 * invitation. A `turn` entry naming a provider, or one an import leaves out
 * ({@link hasFixedSignIn}), is in no list, and the others keep their places in
 * `raw`, the document as the file holds it. */
function relayUrlLists(
  { turn = [], stun = [], invitationRelay }: WebRTCConnectionConfig,
  raw: unknown,
): Array<RelayUrlList> {
  const entriesOf = (kind: "turn" | "stun", written: Array<unknown>) =>
    (kind === "turn"
      ? turnEntryWrittenIndexes(written)
      : stunEntryWrittenIndexes(written.map(String))
    ).map((index) => index + 1);
  const turnEntries = entriesOf("turn", writtenRelayList(raw, "turn"));
  const servers = turn.flatMap((entry, position) =>
    isTurnProviderEntry(entry) || hasFixedSignIn(entry)
      ? []
      : [{ url: entry.url, entry: turnEntries[position] ?? position + 1 }],
  );
  return [
    {
      setting: "connection.turn",
      kind: "turn",
      urls: servers.map(({ url }) => url),
      entries: servers.map(({ entry }) => entry),
      limit: MAX_RELAY_URLS,
    },
    {
      setting: "connection.stun",
      kind: "stun",
      urls: stun,
      entries: entriesOf("stun", writtenRelayList(raw, "stun")),
      limit: MAX_RELAY_URLS,
    },
    ...(["turn", "stun"] as const).map((kind) => {
      const written = writtenRelayList(raw, "invitationRelay", kind);
      return {
        setting: `connection.invitation_relay.${kind}`,
        kind,
        urls: invitationRelay?.[kind] ?? [],
        // An invitation's entry is the url alone, not an object holding it.
        entries: entriesOf(
          kind,
          kind === "turn" ? written.map((url) => ({ url })) : written,
        ),
        limit: MAX_RELAY_LOCATOR_URLS,
      };
    }),
  ];
}

/** What the connection's relay settings hold that refuses the file, one
 * sentence each: a second provider key, unless the file is imported `alone`
 * and none is kept, a url a credential may be written in, and what a save of
 * the Connection settings refuses. A url is named by its entry's place in the
 * list `raw` writes, never by its text. */
function relaySettingProblems(
  connection: WebRTCConnectionConfig,
  raw: unknown,
  alone: boolean,
): Array<string> {
  const turn = connection.turn ?? [];
  const lists = relayUrlLists(connection, raw);
  const problems = [
    ...(!alone && turn.filter(isTurnProviderEntry).length > 1
      ? [
          "connection.turn names more than one Cloudflare TURN key, and this " +
            "app keeps one. Leave one.",
        ]
      : []),
    ...lists.flatMap(({ setting, urls, entries }) =>
      urls.flatMap((url, position) =>
        relayUrlMayHoldCredential(url)
          ? [
              `Entry ${entries[position]} in ${setting} holds an = sign ` +
                "where a credential may be, and this app does not store one. " +
                "Take that part out of the url.",
            ]
          : [],
      ),
    ),
    ...lists.flatMap(({ setting, kind, urls, entries, limit }) => {
      const read = parseRelayUrlLines(urls.join("\n"), kind, limit);
      if (read.ok) return [];
      return read.problems.map(({ line, message }) =>
        line === undefined
          ? `${setting} names more than the ${limit} urls ` +
            "this app keeps. Leave the ones you use."
          : `Entry ${entries[line - 1]} in ${setting}: ${message}.`,
      );
    }),
  ];
  // An entry joining several urls can raise one sentence for each.
  return [...new Set(problems)];
}

/**
 * Refuse relay settings this app does not keep
 * ({@link relaySettingProblems}), whether or not the key file came with them:
 * a configuration imported alone may be completed with its key file later.
 *
 * @throws {ManagedConfigurationRefusedError} naming each problem.
 */
function refuseRelaySettings(
  connection: ConnectionConfig,
  raw: unknown,
  alone: boolean,
): void {
  if (connection.channel !== "webrtc") return;
  const problems = relaySettingProblems(connection, raw, alone);
  if (problems.length > 0)
    throw new ManagedConfigurationRefusedError(
      "This configuration's relay settings cannot be imported as written. " +
        `${problems.join(" ")} Then import it again.`,
    );
}

/** The record's own relay a pair import reads out of the document, and
 * whether it leaves a provider's key out. */
interface ImportedOwnRelay {
  ownRelay?: OwnRelay;
  /** The configuration names a provider's TURN key that the command line
   * would not mint from, so it was not imported. */
  unusedTurnProvider: boolean;
}

/**
 * The record's own relay: the document's TURN, STUN, and WebSocket relay
 * urls, and a provider's TURN key, named by its id alone, its API token
 * dropped. A provider entry the command line would not mint from, as @alcove/relay's
 * `providerTurnEntryToMint` judges it for the same configuration without the
 * entries {@link relaySettingsUsedHere} takes out, is not kept.
 */
function importedOwnRelay(connection: ConnectionConfig): ImportedOwnRelay {
  if (connection.channel !== "webrtc") return { unusedTurnProvider: false };
  const { turn = [], stun = [], websocketRelay } = connection;
  const urls = turnServerEntries(turn).map(({ url }) => url);
  const provider = providerTurnEntryToMint(connection);
  const unusedTurnProvider =
    provider === undefined && turn.some(isTurnProviderEntry);
  if (
    urls.length + stun.length === 0 &&
    websocketRelay === undefined &&
    provider === undefined
  )
    return { unusedTurnProvider };
  return {
    unusedTurnProvider,
    ownRelay: OwnRelaySchema.parse({
      turn: urls,
      stun,
      ...(websocketRelay !== undefined && { websocket: websocketRelay }),
      ...(provider !== undefined && {
        provider: { provider: provider.provider, keyId: provider.keyId },
      }),
    }),
  };
}

/** The relay registrar a webrtc connection names, which becomes the record's
 * own field. */
function importedRelayRegistrar(
  connection: ConnectionConfig,
): RelayRegistrar | undefined {
  return connection.channel === "webrtc"
    ? connection.relayRegistrar
    : undefined;
}

/**
 * The side this party takes, read from a webrtc `connection.role`, and none on
 * any other channel. A webrtc file that names none is refused rather than
 * guessed: the role decides which rendezvous id each party registers under,
 * and the CLI refuses a roleless webrtc connection on the same grounds
 * (`apps/cli/src/run/prepare.ts`).
 */
function importedSide(
  connection: ConnectionConfig,
): ManagedExchangeSide | undefined {
  if (connection.channel !== "webrtc") return undefined;
  const { role } = connection;
  if (role === undefined)
    throw new ManagedConfigurationRefusedError(
      "This configuration does not say which side of the exchange you take. " +
        "Add role: inviter or role: acceptor to its connection - whichever " +
        "you agreed on with your partner - and import it again.",
    );
  return role;
}

/**
 * The max-age policy the document holds, refusing a secret-bearing
 * `authentication` block. The CLI reads `shared_secret` and `expires` from
 * `.alcove.key` and strips them from a configuration that names them; this
 * import refuses instead, so the one route a secret takes into this browser
 * from the command line is the key file, read on its own terms
 * ({@link readManagedCommandLineKeyFile}).
 */
function importedTokenMaxAgeDays(document: ExchangeSpec): number | undefined {
  const authentication = document.authentication;
  if (authentication === undefined) return undefined;
  const named = [
    ...(authentication.sharedSecret !== undefined ? ["shared_secret"] : []),
    ...(authentication.expires !== undefined ? ["expires"] : []),
  ];
  if (named.length > 0)
    throw new ManagedConfigurationRefusedError(
      "This configuration's authentication block holds " +
        named.join(" and ") +
        ". Alcove reads the secret from the key file, never from " +
        "alcove.yaml, so remove " +
        (named.length === 1 ? "that line" : "those lines") +
        " and import it again. To run the exchange in this browser, choose " +
        "the key file beside it as well.",
    );
  return authentication.tokenMaxAgeDays;
}

/**
 * The document a record stores: the parsed file with the local fields taken
 * out of it -- no webrtc `role` or `relay_registrar` on the connection, no
 * relay addresses unless `keepsRelay`, no `authentication` block --
 * re-validated so what is stored is a schema parse result rather than an
 * edited object.
 *
 * @throws {ManagedConfigurationRefusedError} if the document without those
 *   fields is not a valid exchange file.
 */
function storedDocument(
  document: ExchangeSpec,
  connection: ConnectionConfig,
  keepsRelay: boolean,
): ExchangeSpec {
  const { authentication: _authentication, ...rest } = document;
  return importedDocument({
    ...rest,
    connection: withoutLocalConnectionFields(connection, keepsRelay),
  });
}

/** Refuse a document holding a top-level field this app does not keep. */
function refuseFieldsOutsideComposableDocument(
  document: ExchangeSpec,
  source: RefusedDocumentSource,
): void {
  const outside = fieldsOutsideComposableDocument(document);
  if (outside.length > 0 && source === "backup")
    throw new ManagedConfigurationRefusedError(
      "This backup's configuration holds settings this app does not keep: " +
        outside.join(", ") +
        ". Remove them from the configuration inside the backup file and " +
        "import it again.",
    );
  if (outside.length > 0)
    throw new ManagedConfigurationRefusedError(
      "This configuration holds settings this app does not keep. Remove " +
        "these top-level lines and import it again: " +
        outside.join(", ") +
        ". The configuration this app hands back leaves them out, so add " +
        "them back to that file before you run it.",
    );
}

/**
 * Refuse a stored exchange document -- the one a backup file embeds -- holding
 * a connection field outside its channel's allowlist, a literal credential, or
 * a top-level field this app does not keep, worded for a backup file. A relay
 * entry {@link relaySettingsUsedHere} would leave out is refused. `raw` is the
 * document before the schema parse, so a `server` key the parse strips is
 * still measured.
 *
 * @throws {ManagedConfigurationRefusedError} naming the refused fields.
 */
export function refuseDocumentNotHeld(
  document: ExchangeSpec,
  raw: unknown,
): void {
  importedConnection(document, raw, "backup");
  refuseFieldsOutsideComposableDocument(document, "backup");
}

/**
 * Refuse a backup file's own-relay setting holding a url a credential may be
 * written in ({@link relayListsNotHeld}).
 *
 * @throws {ManagedConfigurationRefusedError} naming the refused lists.
 */
export function refuseOwnRelayNotHeld(ownRelay: OwnRelay | undefined): void {
  const lists = relayListsNotHeld(ownRelay);
  if (lists.length === 0) return;
  throw new ManagedConfigurationRefusedError(
    "This backup's own relay setting holds a url that names a user, sets a " +
      "query other than transport, or holds another = sign, where a " +
      "credential may be: " +
      lists.map((kind) => `local.ownRelay.${kind}`).join(", ") +
      ". This app does not store a credential. Take that part out of the url " +
      "in the backup file and import it again.",
  );
}

/**
 * The record fields a command-line `alcove.yaml` supplies: parsed, and refused
 * where this app cannot hold it. Holds no secret; one is added only from a key
 * file read on its own terms ({@link readManagedCommandLineKeyFile}). With
 * `alone`, no key file came with it, and the relay addresses it names stay in
 * its document. The relay settings this app cannot use are left out and
 * returned ({@link relaySettingsUsedHere}).
 */
function commandLineExchange(
  source: string,
  alone: boolean,
): {
  fields: NewManagedExchange;
  unusedTurnProvider: boolean;
  settingsLeftOut: Array<ManagedSettingLeftOut>;
} {
  const raw = parseSensitiveYaml(source, "command-line exchange configuration");
  refuseProviderOptionsNotPlain(raw, "command line");
  const document = importedDocument(raw);
  const stated = importedConnection(document, raw, "command line");
  refuseRelaySettings(stated, raw, alone);
  const { connection, settingsLeftOut } = relaySettingsUsedHere(
    stated,
    raw,
    alone,
  );
  const side = importedSide(connection);
  const tokenMaxAgeDays = importedTokenMaxAgeDays(document);
  const relayRegistrar = importedRelayRegistrar(connection);
  const { ownRelay, unusedTurnProvider } = alone
    ? { unusedTurnProvider: false }
    : importedOwnRelay(connection);
  const exchangeFile = storedDocument(document, connection, alone);
  refuseFieldsOutsideComposableDocument(exchangeFile, "command line");
  return {
    fields: {
      label: IMPORTED_CONFIGURATION_LABEL,
      exchangeFile,
      ...(side !== undefined ? { side } : {}),
      ...(tokenMaxAgeDays !== undefined ? { tokenMaxAgeDays } : {}),
      ...(relayRegistrar !== undefined ? { relayRegistrar } : {}),
      ...(ownRelay !== undefined ? { ownRelay } : {}),
    },
    unusedTurnProvider,
    settingsLeftOut,
  };
}

/**
 * Read a command-line `alcove.yaml` as a configuration-only managed exchange
 * record: parsed, refused where this app cannot hold it, and built through
 * {@link buildManagedExchangeRecord} -- a fresh `id`, no shared secret, and the
 * record schema's own validation, whose configuration-only rule keeps every
 * run-derived field off it. Pure: nothing is stored here, so a refusal leaves
 * the store untouched.
 *
 * @throws {UsageError} if the bytes are not parseable YAML.
 * @throws {ManagedConfigurationRefusedError} if the document is not a valid
 *   exchange file, or is one this app cannot hold (a field outside what it
 *   composes, a secret, a webrtc connection naming no role, or relay settings
 *   {@link refuseRelaySettings} refuses).
 * @throws {ZodError} if the record built from the document is not a valid
 *   record.
 */
export function readManagedCommandLineConfiguration(
  source: string,
): ManagedExchangeRecord {
  return readManagedCommandLineConfigurationImport(source).record;
}

/** A command-line `alcove.yaml` read on its own
 * ({@link readManagedCommandLineConfiguration}). */
export interface ManagedCommandLineConfigurationRead {
  record: ManagedExchangeRecord;
  /** The settings the read left out because this app cannot use them. */
  settingsLeftOut: Array<ManagedSettingLeftOut>;
}

/** {@link readManagedCommandLineConfiguration}, also returning the settings it
 * left out, so the import can name them. Throws what that function throws. */
export function readManagedCommandLineConfigurationImport(
  source: string,
): ManagedCommandLineConfigurationRead {
  const { fields, settingsLeftOut } = commandLineExchange(source, true);
  return { record: buildManagedExchangeRecord(fields), settingsLeftOut };
}

/** The browser signing identity the operator chose for a command-line pair
 * that signs, as this browser's store holds it. */
export interface ManagedPairSigner {
  /** The identity's certificate fingerprint. */
  fingerprint: string;
  /** The party name its certificate states. */
  name: string;
}

/**
 * Raised where a command-line pair signs receipts with a certificate
 * (`signing.mode: certificate`) and the import was given no signing identity:
 * the operator chooses one, from this browser or from its identity file, and
 * the import runs again with it. Raised after both files are read, and
 * nothing is written.
 */
export class ManagedImportSigningIdentityNeededError extends Error {
  /** The party name the identity's certificate must state:
   * `linkage_terms.identity`, as the file wrote it. */
  readonly partyName: string;
  /** The `signing.identity_file` the configuration names, as the file wrote
   * it, or `undefined` where it names none. */
  readonly identityFile: string | undefined;

  constructor(partyName: string, identityFile: string | undefined) {
    super("this configuration signs receipts and needs a signing key");
    this.name = "ManagedImportSigningIdentityNeededError";
    this.partyName = partyName;
    this.identityFile = identityFile;
  }
}

/**
 * Raised where the signing identity chosen for a command-line pair cannot
 * sign it: its certificate names another party, or this browser no longer
 * holds it in a form that passes its check. Its message is shown to the
 * operator.
 */
export class ManagedPairSigningRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedPairSigningRefusedError";
  }
}

/** The refusal of a certificate-mode pair that names no party. */
const UNNAMED_SIGNING_PARTY_REFUSAL =
  "This configuration signs receipts (signing.mode: certificate) but sets " +
  "no linkage_terms.identity, the party name its certificate states. Set " +
  "linkage_terms.identity to your party's name, then import both files again.";

/**
 * Refuse a pair whose `signing` block this app cannot sign: a certificate
 * block beside terms that name no party for the certificate to state.
 *
 * @throws {ManagedConfigurationRefusedError}
 */
function refusePairSigningNotRun(exchangeFile: ExchangeSpec): void {
  if (
    exchangeFile.signing?.mode === "certificate" &&
    (exchangeFile.linkageTerms.identity ?? "") === ""
  )
    throw new ManagedConfigurationRefusedError(UNNAMED_SIGNING_PARTY_REFUSAL);
}

/**
 * The `signingIdentity` a pair's record holds: none unless its `signing`
 * block is in `certificate` mode, and then `signer`, whose certificate must
 * name the configuration's own party.
 *
 * @throws {ManagedImportSigningIdentityNeededError} where the block signs and
 *   no signer is given.
 * @throws {ManagedPairSigningRefusedError} where the signer's certificate
 *   names another party.
 */
function pairSigningIdentity(
  exchangeFile: ExchangeSpec,
  signer: ManagedPairSigner | undefined,
): ManagedSigningIdentityField {
  const { signing, linkageTerms } = exchangeFile;
  if (signing?.mode !== "certificate") return NO_SIGNING_IDENTITY;
  const partyName = linkageTerms.identity ?? "";
  if (signer === undefined)
    throw new ManagedImportSigningIdentityNeededError(
      partyName,
      signing.identityFile,
    );
  if (signer.name !== partyName)
    throw new ManagedPairSigningRefusedError(
      `The key you chose signs as "${signer.name}", and this ` +
        `configuration's linkage_terms.identity is "${partyName}". Choose ` +
        `the key for "${partyName}", or load its signing key file.`,
    );
  return { kind: "browser", fingerprint: signer.fingerprint };
}

/**
 * Raised when a file chosen as a configuration's `.alcove.key` is not one: it
 * is over the size cap, does not parse, or holds something other than the pair
 * Alcove writes there. Its message states what is wrong in fixed words and
 * never a byte of the file, whose contents are the secret.
 */
export class ManagedKeyFileRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManagedKeyFileRefusedError";
  }
}

/** The label a failed parse of the key file names, and nothing else: the file's
 * bytes are the secret (see `parseSensitiveJson`). */
const KEY_FILE_PARSE_LABEL = "command-line key file";

/** What is wrong with a key file, each stated without any value it holds. */
const KEY_FILE_PROBLEMS = {
  oversize: "it is larger than a key file can be",
  notJson: "it is not a JSON file",
  notObject:
    "it does not hold the sharedSecret and expires fields a key file holds",
  missingSecret: "it has no sharedSecret",
  malformedSecret:
    "its sharedSecret is not an Alcove shared secret (43 base64url " +
    "characters, as Alcove writes it)",
  malformedExpires:
    "its expires is not a date and time in the form Alcove writes, such " +
    "as 2026-12-31T00:00:00.000Z",
  malformedRotationInFlight:
    "its rotationInFlightSince is not a date and time in the form Alcove " +
    "writes, so the file was written by hand or damaged; write the file " +
    "again from the command line, or remove that field",
  malformedRelayRegistrationPending:
    "its relayRegistrationPendingSince is not a date and time in the form " +
    "Alcove writes, so the file was written by hand or damaged; write the " +
    "file again from the command line, or remove that field",
  malformedRotationHistory:
    "its rotationHistory is not the list Alcove writes, so the file was " +
    "written by hand or damaged; write the file again from the command " +
    "line, or remove that field",
} as const;

/** A problem {@link KEY_FILE_PROBLEMS} names. */
type KeyFileProblem = keyof typeof KEY_FILE_PROBLEMS;

/** The order the problems of one file are named in. */
const KEY_FILE_PROBLEM_ORDER: ReadonlyArray<KeyFileProblem> = [
  "missingSecret",
  "malformedSecret",
  "malformedExpires",
  "malformedRotationInFlight",
  "malformedRelayRegistrationPending",
  "malformedRotationHistory",
];

/** Which problems a failed key-pair parse shows, read off each issue's code
 * and top-level field name only -- never an issue message, which may be
 * composed from the value. An issue matching none of them names the whole
 * shape. */
function keyPairProblems(
  error: ZodError,
  parsed: object,
): Array<KeyFileProblem> {
  const found = new Set<KeyFileProblem>();
  for (const issue of error.issues) {
    if (issue.path[0] === "sharedSecret")
      found.add("sharedSecret" in parsed ? "malformedSecret" : "missingSecret");
    else if (issue.path[0] === "expires") found.add("malformedExpires");
    else if (issue.path[0] === "rotationInFlightSince")
      found.add("malformedRotationInFlight");
    else if (issue.path[0] === "relayRegistrationPendingSince")
      found.add("malformedRelayRegistrationPending");
    else if (issue.path[0] === "rotationHistory")
      found.add("malformedRotationHistory");
    else found.add("notObject");
  }
  if (found.has("notObject")) return ["notObject"];
  return KEY_FILE_PROBLEM_ORDER.filter((problem) => found.has(problem));
}

/** The refusal for a key file, naming each problem found. */
function keyFileRefusal(
  problems: Array<KeyFileProblem>,
): ManagedKeyFileRefusedError {
  return new ManagedKeyFileRefusedError(
    "The key file is not one this app can use: " +
      problems.map((problem) => KEY_FILE_PROBLEMS[problem]).join("; ") +
      ". Choose the key file Alcove wrote beside this alcove.yaml and " +
      "import the two again. Nothing was imported.",
  );
}

/**
 * Read a command-line `.alcove.key` into the key pair a record holds: the
 * shared secret and any `expires`, the JSON object Alcove writes there. The
 * configuration's schema parse never sees this file, so it is validated here
 * on its own: capped, parsed through the sensitive-JSON chokepoint, and read
 * against the key-file schema every application shares ({@link KeyFileSchema}),
 * which refuses a field it does not know as one a newer Alcove wrote. Pure.
 *
 * @throws {ManagedKeyFileRefusedError} if the file is over the cap, is not
 *   JSON, is not the key pair, or was written by a newer Alcove; the message
 *   names which, never a value.
 */
export function readManagedCommandLineKeyFile(
  source: string,
): ManagedExchangeKeyFields {
  return readManagedCommandLineKeyFileFields(source).fields;
}

/** A command-line key file read ({@link readManagedCommandLineKeyFile}), with
 * the names of the fields it holds that the read dropped. */
export interface ManagedCommandLineKeyFileRead {
  fields: ManagedExchangeKeyFields;
  /** Names only, as the migrated file names them, in schema order; never a
   * value. */
  unreadFieldNames: Array<string>;
}

/** {@link readManagedCommandLineKeyFile}, also returning the names of the
 * fields the migrated file holds that the read dropped. Throws what that
 * function throws.
 *
 * @internal
 * @param schema the key file's validator; the one every application shares
 *   by default, a parameter so a test reads under a migration table of its
 *   own. */
export function readManagedCommandLineKeyFileFields(
  source: string,
  schema: z.ZodType<KeyFile, unknown> = KeyFileSchema,
): ManagedCommandLineKeyFileRead {
  if (new TextEncoder().encode(source).byteLength > MAX_KEY_FILE_IMPORT_BYTES)
    throw keyFileRefusal(["oversize"]);
  let parsed: unknown;
  try {
    parsed = parseSensitiveJson(source, KEY_FILE_PARSE_LABEL);
  } catch {
    throw keyFileRefusal(["notJson"]);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw keyFileRefusal(["notObject"]);
  const result = schema.safeParse(parsed);
  if (result.success)
    return {
      fields: result.data,
      unreadFieldNames: keyFileUnreadFieldNames(
        result.data,
        KEY_FILE_FIELDS_NOT_NAMED,
      ),
    };
  const newer = newerKeyFileRefusal(result.error);
  if (newer !== undefined) throw newer;
  throw keyFileRefusal(keyPairProblems(result.error, parsed));
}

/** The refusal of a key file the schema refuses by its version: one a newer
 * Alcove wrote, stating a newer `version` or a field this build does not read,
 * or an earlier version whose migration failed. The schema's message names
 * the version or the field, redacted where the name is secret-shaped, and for
 * a failed migration the version found, the current version and the cause;
 * never a value. */
function newerKeyFileRefusal(
  error: ZodError,
): ManagedKeyFileRefusedError | undefined {
  const issue = keyFileRefusedAsNewer(error)
    ? error.issues[0]
    : error.issues.find(
        (candidate) =>
          candidate.code === "custom" &&
          candidate.path.length === 1 &&
          candidate.path[0] === "version",
      );
  if (issue === undefined) return undefined;
  return new ManagedKeyFileRefusedError(
    `${issue.message} Nothing was imported.`,
  );
}

/** What an SFTP pair runs with here that its files do not decide: the SFTP
 * relay this browser reaches the server through, and this party's side. */
export interface ManagedPairSftpAnswer {
  relayUrl: string;
  side: ManagedExchangeSide;
}

/**
 * Raised where a command-line pair runs over SFTP and the import was given no
 * {@link ManagedPairSftpAnswer}: the operator states the relay, which the
 * page offers pre-filled, and the side, and the import runs again with them.
 * Raised after both files are read, and nothing is written.
 */
export class ManagedImportSftpRelayNeededError extends Error {
  /** The configuration's `connection.sftp_relay`, or `undefined` where it
   * names none. */
  readonly configurationRelay: string | undefined;

  constructor(configurationRelay: string | undefined) {
    super("this configuration runs over SFTP and needs an SFTP relay");
    this.name = "ManagedImportSftpRelayNeededError";
    this.configurationRelay = configurationRelay;
  }
}

/** A channel this app does not run a configuration on, as its refusal names
 * it. */
const ELSEWHERE_CHANNEL_NOUNS: Record<ManagedElsewhereChannel, string> = {
  sftp: "SFTP",
  filedrop: "a shared folder",
};

/** The end of each refusal of an SFTP pair this browser does not run. */
const SFTP_PAIR_RUN_ELSEWHERE =
  "which this browser does not run, so its key file cannot be used here. " +
  "Import the alcove.yaml on its own to edit its settings here, and run the " +
  "exchange with Alcove.";

/**
 * What makes `connection` one this browser does not run, as a phrase
 * following "This configuration", or `undefined` where it runs it: on a
 * server named by a plain address, as for an SFTP invitation it accepts.
 */
export function sftpConnectionNotRunHere(
  connection: SFTPConnectionConfig,
): string | undefined {
  return isBareSftpHost(connection.server.host)
    ? undefined
    : "names an SFTP server that is not a plain address";
}

/**
 * Refuse an SFTP pair this browser cannot run
 * ({@link sftpConnectionNotRunHere}).
 *
 * @throws {ManagedConfigurationRefusedError}
 */
function refusePairSftpNotRun(connection: SFTPConnectionConfig): void {
  const reason = sftpConnectionNotRunHere(connection);
  if (reason !== undefined)
    throw new ManagedConfigurationRefusedError(
      `This configuration ${reason}, ${SFTP_PAIR_RUN_ELSEWHERE}`,
    );
}

/**
 * The record fields an SFTP pair runs with here: `answer`'s relay and side,
 * and the document without its `connection.sftp_relay`, which the record's
 * `sftpRelayUrl` replaces and the export writes back. None on another
 * channel.
 *
 * @throws {ManagedImportSftpRelayNeededError} on sftp with no `answer`.
 * @throws {ManagedConfigurationRefusedError} if the document without the
 *   relay line is not a valid exchange file.
 */
function pairSftpFields(
  exchangeFile: ExchangeSpec,
  answer: ManagedPairSftpAnswer | undefined,
): Partial<NewManagedExchange> {
  const { connection } = exchangeFile;
  if (connection.channel !== "sftp") return {};
  if (answer === undefined)
    throw new ManagedImportSftpRelayNeededError(connection.sftpRelay);
  const { sftpRelay: _sftpRelay, ...held } = connection;
  return {
    exchangeFile: importedDocument({ ...exchangeFile, connection: held }),
    side: answer.side,
    sftpRelayUrl: answer.relayUrl,
  };
}

/**
 * Read a command-line `alcove.yaml` and the `.alcove.key` beside it as a
 * RUNNABLE managed exchange record: the configuration read exactly as
 * {@link readManagedCommandLineConfiguration} reads it, the key file read by
 * {@link readManagedCommandLineKeyFile}, and the pair set on the record as its
 * `sharedSecret` and `expires` -- the one record field the store keeps a secret
 * in. The relay registrar the configuration names, and a pending relay key
 * registration the key file records, are set on the record, so the first run
 * here retries the registration, and so is the key file's rotation history, its
 * newest entries up to the record's bound. Pure: nothing is stored here.
 *
 * A configuration this app does not run -- another channel, or a part it
 * cannot run -- is refused with its key file rather than installed without it:
 * the record schema holds a secret only where this app runs the exchange, and
 * the operator chose the key file to run it here. A `certificate` signing
 * block runs here with `signer`, held as the record's `signingIdentity`, and
 * its partner fingerprint stays in the document as the record's pin.
 *
 * @throws {UsageError} if the configuration is not parseable YAML.
 * @throws {ManagedConfigurationRefusedError} if the configuration is refused,
 *   or is one this app does not run.
 * @throws {ManagedKeyFileRefusedError} if the key file is refused.
 * @throws {ManagedImportSigningIdentityNeededError} if the configuration
 *   signs with a certificate and no `signer` is given.
 * @throws {ManagedPairSigningRefusedError} if `signer` signs as another party.
 * @throws {ZodError} if the record built from the pair is not a valid record.
 */
export function readManagedCommandLinePair(
  configurationSource: string,
  keySource: string,
  signer?: ManagedPairSigner,
): RunnableManagedExchangeRecord {
  return readManagedCommandLinePairImport(
    configurationSource,
    keySource,
    signer,
  ).record;
}

/** A command-line pair read into a record
 * ({@link readManagedCommandLinePair}). */
export interface ManagedCommandLinePairRead {
  record: RunnableManagedExchangeRecord;
  /** The names of the fields the key file holds that the read dropped, as
   * the migrated file names them and in schema order; empty where it holds
   * none. Never a value. */
  unreadKeyFileFields: Array<string>;
  /** Whether the configuration names a provider's TURN key that the command
   * line would not use, which the read dropped. */
  unusedTurnProvider: boolean;
  /** The settings the read left out because this app cannot use them. */
  settingsLeftOut: Array<ManagedSettingLeftOut>;
}

/** {@link readManagedCommandLinePair}, also returning the key-file fields it
 * did not read and the settings it left out, so the import can name them. An SFTP pair this browser can
 * run ({@link refusePairSftpNotRun}) runs with `sftp`'s relay and side
 * ({@link pairSftpFields}). Throws what that function throws, and
 * {@link ManagedImportSftpRelayNeededError} on sftp with no `sftp`. */
export function readManagedCommandLinePairImport(
  configurationSource: string,
  keySource: string,
  signer?: ManagedPairSigner,
  sftp?: ManagedPairSftpAnswer,
): ManagedCommandLinePairRead {
  const { fields, unusedTurnProvider, settingsLeftOut } = commandLineExchange(
    configurationSource,
    false,
  );
  const channel = channelThisAppDoesNotRun(fields.exchangeFile);
  if (fields.exchangeFile.connection.channel === "sftp")
    refusePairSftpNotRun(fields.exchangeFile.connection);
  else if (channel !== undefined)
    throw new ManagedConfigurationRefusedError(
      `This configuration runs over ${ELSEWHERE_CHANNEL_NOUNS[channel]}, ` +
        "which this app does not run, so its key file cannot be used here. " +
        "Import the alcove.yaml on its own to edit its settings here, and " +
        "run the exchange in the console or on the command line.",
    );
  refusePairSigningNotRun(fields.exchangeFile);
  const { fields: key, unreadFieldNames } =
    readManagedCommandLineKeyFileFields(keySource);
  const signingIdentity = pairSigningIdentity(fields.exchangeFile, signer);
  const parts = documentPartsThisAppDoesNotRun(
    fields.exchangeFile,
    signingIdentity,
  );
  if (parts.length > 0)
    throw new ManagedConfigurationRefusedError(
      "This configuration holds " +
        parts.join(", ") +
        ", which this app does not run, so its key file cannot be used here. " +
        "Import the alcove.yaml on its own to edit its settings here, and " +
        "run the exchange with Alcove.",
    );
  const record = runnableManagedExchangeOrRefuse(
    buildManagedExchangeRecord({
      ...fields,
      ...pairSftpFields(fields.exchangeFile, sftp),
      signingIdentity,
      sharedSecret: key.sharedSecret,
      ...(key.expires !== undefined ? { expires: key.expires } : {}),
      ...(key.relayRegistrationPendingSince !== undefined
        ? { relayRegistrationPendingSince: key.relayRegistrationPendingSince }
        : {}),
      ...(key.rotationHistory !== undefined
        ? {
            rotationHistory: key.rotationHistory.slice(
              0,
              ROTATION_HISTORY_MAX_ENTRIES,
            ),
          }
        : {}),
    }),
  );
  return {
    record,
    unreadKeyFileFields: unreadFieldNames,
    unusedTurnProvider,
    settingsLeftOut,
  };
}
