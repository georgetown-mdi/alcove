/**
 * The command-line export of a managed (recurring) exchange: the record
 * composed into the two files `alcove exchange` opens -- `alcove.yaml` and
 * `alcove.key` -- plus the command that runs them, letting an operator with
 * a host scheduler move a managed exchange onto the CLI
 * (docs/notes/managed-exchange-design.md, "Who this is for").
 *
 * This module is the pure half -- no download and no store write; it reads
 * the record and the default relay this build names.
 *
 * - It SPLITS the export artifact rather than serializing a second format.
 *   The config text is core's {@link serializeExchangeDocument}, the writer
 *   Alcove's own `saveConfig` uses, and the key fields are the artifact
 *   module's {@link keyFileFieldsFromRecord}: the CLI's own file shapes
 *   (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Export artifact"). This adds only
 *   the two files' framing and the two fields the artifact does not hold.
 * - It INJECTS a webrtc `connection.role` from the record's local `side`, at
 *   export time only: the stored document holds none (docs/spec/MANAGED_EXCHANGE_RECORD.md,
 *   "Role: a local `side` field, not the document"), while the CLI derives its
 *   rendezvous peer id from `role` (`apps/cli/src/run/prepare.ts`). The sftp and
 *   filedrop connections have no `role`. Nothing here writes back.
 * - It INJECTS an SFTP record's relay as `connection.sftp_relay`, and, where
 *   the record signs in with this browser's key alone, a
 *   `connection.server.private_key` placeholder the command line refuses
 *   until the operator names their own key file.
 * - It INCLUDES the max-age policy in the document as
 *   `authentication.token_max_age_days`: the CLI stamps a rotated token's
 *   `expires` only from that config key. The EXPORTED document may hold an
 *   `authentication` block while the STORED document must not (the read-path
 *   refine in {@link ./managedExchangeRecord.ts}); the spelling is the
 *   block's operator-authored, secret-free one, and the block is a strict
 *   object, so a typo fails closed.
 * - It REFUSES a record a relay url holds (`managedRelayUrlHold`),
 *   whose lists the command line refuses.
 * - It REFUSES any stored document the app could not have held: a
 *   connection holding a field outside what a configuration on its channel
 *   holds, or a literal credential, a stored `authentication` block, or a
 *   top-level document field outside what a command-line configuration holds.
 *   Each is reachable only by importing a hand-crafted artifact, whose embedded
 *   document validates against the full exchange schema -- which can represent
 *   a TURN `credential`, a `provider_options` map, a PeerJS
 *   `server.key`/`server.username`, and a shared secret. A
 *   connection on a channel this app does not run exports like any other:
 *   exporting it is how the operator runs it, and an sftp `@path` reference it
 *   holds is written back as read, for the CLI to resolve
 *   (`apps/cli/src/util/atSignRefs.ts`). A `signing` block a configuration-only
 *   record holds is written back as read too, and so is one a record that
 *   runs here holds: mode `none`, or `certificate` beside a browser signing
 *   identity, the only modes the record schema admits beside a secret. A
 *   `certificate` block beside a browser identity is written with its partner
 *   pin and an `identity_file`: the one the imported configuration named, or
 *   else the file name this browser offers that identity's file under, in the
 *   folder the command runs in. The browser never writes that file: its key
 *   is not extractable, so the operator saves the file they hold there.
 * - It WRITES the exchange's own relay settings, which a command-line run
 *   lists before the invitation's as a run here does: its TURN urls as
 *   `connection.turn` entries whose credential each run mints from the shared
 *   secret, so no credential is written, its STUN urls as `connection.stun`,
 *   and its WebSocket relay as `connection.websocket_relay`. This build's
 *   default relay is not written, even where those settings name it, unless a
 *   command-line run enrolls for it ({@link defaultRelayUrlsLeftOut}).
 * - It WRITES the relay key registration a record's runs make: the registrar
 *   as `connection.relay_registrar`, beside the own TURN urls it serves, which
 *   the command line requires there, and a pending registration as the key
 *   file's own marker,
 *   which the command line's next run retries before it dials. It writes them
 *   whatever relay the invitation named, and writes that relay whole as
 *   `connection.invitation_relay`, its registrar included, since a
 *   command-line run lists it beside its own and enrolls at its registrar
 *   when the relay it allocates on is one the invitation names, or when it
 *   dials the invitation's WebSocket relay under the derived id. A
 *   registrar with no own TURN url to write, and a registration a re-invite
 *   left pending, which no run can confirm, are refused.
 * - It WRITES the provider TURN key the record's own relay names as the first
 *   `connection.turn` entry, its `api_token` an `@`-file in the folder the
 *   command runs in ({@link turnProviderTokenFileName}): the token this
 *   browser holds is never exported.
 * - It WRITES the record's own allowed relays, which a run here applies, as
 *   `connection.allowed_relays`, with the rest of the stored connection; the
 *   import reads the field back onto the record.
 *
 * The key file is a plaintext credential under the CLI key file's own trust
 * model: custody and storage permissions, never a passphrase (the spec's
 * "Plaintext, custody-protected"; docs/SECURITY_DESIGN.md, "Key file
 * security"). The configuration half holds no secret -- the shared secret
 * and any `expires` ride the key file alone.
 */

import { ExchangeSpecSchema } from "@alcove/core/config/exchangeSpec";
import { relayRegistrarLabel } from "@alcove/core/relayRegistrarClient";
import { selectRunRelay } from "@alcove/core/relayCredential";
import { serializeExchangeDocument } from "@alcove/core/config/exchangeDocument";
import { serializeKeyFile } from "@alcove/core/config/keyFile";

import {
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";

import {
  HANDOFF_LOG_FILE_NAME,
  bindPathsIn,
} from "@alcove/printed-run-commands/handoffBindPaths";
import { shellJoinCommand } from "@alcove/printed-run-commands/commandLineQuoting";

import { defaultRelayBuild } from "@utils/clientConfig";

import { defaultRelayForRun } from "../transport/defaultRelay";
import { signingIdentityFileName } from "../signingIdentityStore";

import {
  configurationOnlyConnectionFieldsNotHeld,
  connectionFieldsNotHeld,
  fieldsOutsideComposableDocument,
  literalCredentialFields,
  ownRelayRefusal,
  storedCredentialRefusal,
} from "./managedCommandLineDocument";

import {
  managedSigningFingerprint,
  refuseManagedRelayUrlHold,
} from "./managedExchangeRecord";
import { MANAGED_RELAY_REENROLLMENT_STEP } from "./managedFailureCopy";
import { keyFileFieldsFromRecord } from "./managedExchangeArtifact";

import { MANAGED_INPUT_FILE_NAME } from "./managedInputHandle";

import type {
  ConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { HandoffBindPath } from "@alcove/printed-run-commands/handoffBindPaths";
import type { OwnRelay } from "../transport/ownRelaySetting";

/** The config file name `alcove exchange` reads at its default config path
 * (`DEFAULT_CONFIG_PATH`, `apps/cli/src/config.ts`), so a run in the folder
 * holding the exported files needs no `--config-file`. */
export const CRON_EXPORT_CONFIG_FILE_NAME = "alcove.yaml";

/** The key file name the export downloads and the emitted command's
 * `--key-file` names. It is not the CLI's default, `.alcove.key`
 * (`DEFAULT_KEY_PATH`, `apps/cli/src/keyFile.ts`): Chromium drops a leading dot
 * from a download's name, so that file would not land under it. */
export const CRON_EXPORT_KEY_FILE_NAME = "alcove.key";

/** The input CSV the emitted command links: the name a browser run reads from
 * the exchange's working folder, so the folder keeps one layout on either side.
 * It is a positional argument of the command rather than a hole in the exported
 * configuration. */
export const CRON_EXPORT_INPUT_FILE_NAME = MANAGED_INPUT_FILE_NAME;

/** The output the emitted command names: the folder it runs in
 * (docs/spec/EXCHANGE_RECORD.md, Result file name). Passing an output path
 * (rather than defaulting to stdout) is what gets the matched-records CSV the
 * owner-only treatment the key file gets -- a shell redirect leaves it at the
 * umask (see docs/SECURITY_DESIGN.md, "Key file security", Result CSV output). */
export const CRON_EXPORT_OUTPUT_FOLDER = "./";

/** The media type the configuration half is written to disk under: the exchange
 * document is the YAML the CLI's config loader reads. */
export const CRON_EXPORT_CONFIG_MIME = "application/yaml";

/** The media type the key half is written to disk under: the key file is the
 * JSON document the CLI's key-file reader parses. */
export const CRON_EXPORT_KEY_MIME = "application/json";

/** One exported file: the name it must be saved under for the emitted command to
 * find it, its exact contents, and the media type it is written under. */
interface ManagedCronExportFile {
  /** The file name the CLI opens this content at. */
  fileName: string;
  /** The file's contents, ready to write verbatim. */
  text: string;
  /** The media type a download writes the file under. */
  mimeType: string;
}

/**
 * The configuration half of the command-line hand-off: the `alcove.yaml` the
 * CLI loads, and the invocation that runs it. The command names no path from
 * any machine -- the config is read at its default, and the key at its default
 * or under the exported file's name -- so it runs in the folder the file is
 * saved to, rather than a template with placeholders to fill. It holds no secret, which is what lets a configuration-only record
 * compose it: an sftp credential it names is an `@path` reference.
 */
export interface ManagedCommandLineConfig {
  /** The `alcove.yaml` half: the exchange-file document, with `role` injected
   * and any max-age policy held, and no secret. */
  config: ManagedCronExportFile;
  /** The connection {@link config} writes, as the CLI reads it. */
  connection: ConnectionConfig;
  /** The command to run in the folder holding that file, and the key file where
   * the exchange has one: {@link argv} quoted for a POSIX shell. */
  command: string;
  /** Whether a run of this exchange here uses this build's default relay and
   * a command-line run of {@link config} does not. */
  leavesOutDefaultRelay: boolean;
  /** The `alcove exchange` invocation the command runs, as its arguments. */
  argv: Array<string>;
  /** The absolute paths outside the folder the configuration names, which a
   * container run mounts at their own path. */
  bindPaths: Array<HandoffBindPath>;
  /** The signing identity file {@link config} names, where the exchange signs
   * with a browser identity ({@link ManagedExportedIdentityFile}). */
  signingIdentityFile?: ManagedExportedIdentityFile;
}

/**
 * The `signing.identity_file` an export of an exchange signing with a browser
 * identity writes: `"configuration"` where the imported configuration named
 * the path, `"browser"` where the export named the file this browser offers
 * the identity's file under, a path relative to the folder the command runs
 * in.
 */
export interface ManagedExportedIdentityFile {
  path: string;
  from: "configuration" | "browser";
  /** The fingerprint of the browser identity the exchange signs with, which
   * the file must hold for the partner's pin to accept a command-line run. */
  fingerprint: string;
}

/**
 * Everything the operator needs to run a managed exchange from the command
 * line: the two files and the invocation.
 */
export interface ManagedCronExport extends ManagedCommandLineConfig {
  /** The `alcove.key` half: the shared secret, any `expires`, and any
   * pending relay key registration. A plaintext credential -- this is the file
   * the handover's custody rules are about. */
  key: ManagedCronExportFile;
}

/** The next step after any refusal of a stored exchange's settings. */
const IMPORT_AGAIN_THEN_EXPORT =
  "Import this exchange again from its configuration file, then export again.";

/**
 * Narrow a record's stored connection to what a configuration on its channel
 * holds, refusing any field outside it -- the exchange-file schema alone
 * admits the credential-bearing fields -- and any credential stated as a
 * literal value rather than an `@path`. A hard refusal, not a warning: this is
 * content the import would have refused, reachable only through a hand-crafted
 * artifact.
 */
function heldConnectionOrRefuse({
  exchangeFile,
  sharedSecret,
}: ManagedExchangeRecord): ConnectionConfig {
  const connection = exchangeFile.connection;
  const outside =
    sharedSecret === undefined
      ? configurationOnlyConnectionFieldsNotHeld(connection)
      : connectionFieldsNotHeld(connection);
  if (outside.length > 0)
    throw new Error(
      "This exchange's connection settings include fields this app does " +
        `not export to the command line: ${outside.join(", ")}. ` +
        IMPORT_AGAIN_THEN_EXPORT,
    );
  const literal = literalCredentialFields(connection);
  if (literal.length > 0)
    throw new Error(
      storedCredentialRefusal(
        literal,
        "exported for the command line",
        sharedSecret !== undefined,
      ),
    );
  return connection;
}

/** The urls of this build's default relay that a run of `record` here lists,
 * by the service each is of; none for a configuration-only record, which this
 * browser does not run. */
function defaultRelayUrlsUsed(
  record: Pick<
    ManagedExchangeRecord,
    "sharedSecret" | "defaultRelayOn" | "ownRelay"
  >,
  connection: WebRTCConnectionConfig,
  build: () => DefaultRelayBuild,
): { turn?: string; websocket?: string } {
  if (record.sharedSecret === undefined) return {};
  const inRun = defaultRelayForRun(
    connection.invitationRelay,
    build,
    () => record.defaultRelayOn === true,
    record.ownRelay,
  );
  if (inRun.kind === "none" || inRun.kind === "off") return {};
  const { turnUrl, websocketUrl } = inRun.relay;
  const { allowedRelays } = connection;
  return {
    ...(turnUrlIsAllowed(turnUrl, allowedRelays) && { turn: turnUrl }),
    ...(websocketUrl !== undefined &&
      webSocketRelayUrlIsAllowed(websocketUrl, allowedRelays) && {
        websocket: websocketUrl,
      }),
  };
}

/**
 * The default relay urls a run of `record` here lists and its export leaves
 * out. A run here enrolls for each at the default relay's registrar; a
 * command-line run enrolls only where the invitation names the url and a
 * registrar, or the record names the default relay's registrar, and
 * the relay refuses a run that has not enrolled.
 */
export function defaultRelayUrlsLeftOut(
  record: Pick<
    ManagedExchangeRecord,
    "sharedSecret" | "defaultRelayOn" | "ownRelay" | "relayRegistrar"
  >,
  connection: WebRTCConnectionConfig,
  build: () => DefaultRelayBuild,
): { turn?: string; websocket?: string } {
  const { turn, websocket } = defaultRelayUrlsUsed(record, connection, build);
  const { ownRelay, relayRegistrar } = record;
  const invitation = connection.invitationRelay;
  const invited = invitation?.registrar !== undefined ? invitation : undefined;
  const offer = build();
  const registeredThere =
    offer.kind !== "none" && relayRegistrar?.url === offer.relay.registrarUrl;
  const turnEnrolled =
    turn !== undefined &&
    ((invited?.turn ?? []).includes(turn) ||
      (registeredThere && (ownRelay?.turn ?? []).includes(turn)));
  const websocketEnrolled =
    websocket !== undefined &&
    (invited?.websocket === websocket ||
      (registeredThere && ownRelay?.websocket === websocket));
  return {
    ...(!turnEnrolled && { turn }),
    ...(!websocketEnrolled && { websocket }),
  };
}

/**
 * The connection fields the exchange's own relay settings export as, less the
 * default relay urls `leftOut` names. The provider's TURN key is the first
 * `turn` entry, since the command line mints from it only there.
 *
 * With a relay registrar and no own TURN url, the export is refused rather
 * than written without the registrar, whose absence would leave the relay
 * holding the key of a secret the first command-line run rotates past.
 */
function ownRelayConnectionFields(
  { ownRelay, relayRegistrar }: ManagedExchangeRecord,
  leftOut: { turn?: string; websocket?: string },
): Pick<
  WebRTCConnectionConfig,
  "turn" | "stun" | "websocketRelay" | "relayRegistrar"
> {
  const refusal = ownRelayRefusal(ownRelay, "exported for the command line");
  if (refusal !== undefined) throw new Error(refusal);
  const urls = ownRelay?.turn ?? [];
  if (relayRegistrar !== undefined && urls.length === 0)
    throw new Error(
      `This exchange registers its relay key at ${relayRegistrarLabel(relayRegistrar)}, ` +
        "and the command line registers it only for a TURN relay named in " +
        "the configuration, but this exchange names no TURN url to write " +
        "there. Add your relay's TURN url under Connection settings on this " +
        "exchange's page, or stop registering under Relay registration, then " +
        "export again.",
    );
  const provider = ownRelay?.provider;
  const turn = [
    ...(provider !== undefined
      ? [{ ...provider, apiToken: `@./${turnProviderTokenFileName(provider)}` }]
      : []),
    ...urls.filter((url) => url !== leftOut.turn).map((url) => ({ url })),
  ];
  const stun = ownRelay?.stun ?? [];
  const websocket = ownRelay?.websocket;
  return {
    ...(turn.length > 0 && { turn }),
    ...(stun.length > 0 && { stun: [...stun] }),
    ...(websocket !== undefined &&
      websocket !== leftOut.websocket && { websocketRelay: websocket }),
    ...(relayRegistrar !== undefined && { relayRegistrar }),
  };
}

/** The value the export writes as `connection.server.private_key` for an
 * SFTP exchange that signs in with this browser's key alone. `alcove
 * exchange` refuses a `REPLACE_WITH_` value, naming the field, before it
 * connects, until the operator writes an `@path` to their own key there. */
export const SFTP_PRIVATE_KEY_PLACEHOLDER = "REPLACE_WITH_SSH_PRIVATE_KEY";

/**
 * An sftp connection as the export writes it: the record's SFTP relay, where
 * it runs over SFTP here, as `sftp_relay`, and a credential the command line
 * can sign in with. A connection imported from the command line keeps its
 * `@path` references; one saved from a run here, which signs in with a key
 * that cannot leave this browser, names {@link SFTP_PRIVATE_KEY_PLACEHOLDER}.
 */
function exportedSftpConnection(
  connection: SFTPConnectionConfig,
  sftpRelayUrl: string | undefined,
): SFTPConnectionConfig {
  if (sftpRelayUrl === undefined) return connection;
  const { server } = connection;
  const statesCredential =
    server.password !== undefined || server.privateKey !== undefined;
  return {
    ...connection,
    sftpRelay: sftpRelayUrl,
    server: statesCredential
      ? server
      : { ...server, privateKey: SFTP_PRIVATE_KEY_PLACEHOLDER },
  };
}

/**
 * The connection the export writes: the stored one, its `invitationRelay` and
 * `allowedRelays` whole, with a webrtc `role` set from the record's `side`
 * and the exchange's own relay settings and registrar
 * ({@link ownRelayConnectionFields}). A webrtc record
 * always holds a side (the record schema binds the two), so a missing one is
 * refused rather than exported roleless for the CLI to refuse at the
 * operator's first scheduled run.
 */
function exportedConnection(
  connection: ConnectionConfig,
  record: ManagedExchangeRecord,
  build: () => DefaultRelayBuild,
): ConnectionConfig {
  if (connection.channel === "sftp")
    return exportedSftpConnection(connection, record.sftpRelayUrl);
  if (connection.channel !== "webrtc") return connection;
  if (record.side === undefined)
    throw new Error(
      "This exchange's stored settings are damaged: they do not record " +
        "whether you are the inviter or the acceptor, which the command " +
        "line needs. " +
        IMPORT_AGAIN_THEN_EXPORT,
    );
  return {
    ...connection,
    role: record.side,
    ...ownRelayConnectionFields(
      record,
      defaultRelayUrlsLeftOut(record, connection, build),
    ),
  };
}

/**
 * The file an export's provider `turn` entry names as its `api_token`, in
 * the folder the command runs in: the browser's token is never exported, so
 * the operator saves the token there.
 */
export function turnProviderTokenFileName(
  provider: NonNullable<OwnRelay["provider"]>,
): string {
  return `${provider.provider}-api-token.txt`;
}

/**
 * Refuse a record whose relay key registration a re-invite left pending: the
 * registrar holds the key of the secret the re-invite replaced, which is not
 * kept, so the command line's retry of the key file's marker, signed with the
 * current key, would be refused at its first run.
 */
function assertNoReinviteRegistrationPending(
  record: RunnableManagedExchangeRecord,
): void {
  if (record.relayRegistrationPendingReason !== "reinvite") return;
  const registrar =
    record.relayRegistrar === undefined
      ? "the relay registrar"
      : relayRegistrarLabel(record.relayRegistrar);
  throw new Error(
    "This exchange's re-invite replaced its shared secret, and " +
      `${registrar} has not confirmed the relay key derived from the new ` +
      "one, so a command-line run could not " +
      `register it either. First ${MANAGED_RELAY_REENROLLMENT_STEP}, then ` +
      "export again.",
  );
}

/**
 * Refuse a stored document holding an `authentication` block: the composed
 * document's block is injected from the record's local max-age policy alone,
 * so a stored one would ride the document spread into the configuration half
 * -- `shared_secret` and all. The record read path refines such a document
 * away ({@link ./managedExchangeRecord.ts}); this is that invariant enforced
 * as a check on the shape the composer is actually handed.
 */
function assertNoStoredAuthentication(exchangeFile: ExchangeSpec): void {
  if (exchangeFile.authentication !== undefined)
    throw new Error(
      "This exchange's stored settings are damaged: they include an " +
        "authentication block, which this app does not export to the " +
        "command line. " +
        IMPORT_AGAIN_THEN_EXPORT,
    );
}

/**
 * Refuse a document holding a top-level field outside what a command-line
 * configuration holds ({@link fieldsOutsideComposableDocument}), so the
 * document spread cannot republish a field no import admitted into the
 * emitted alcove.yaml.
 */
function assertComposableDocumentFields(document: ExchangeSpec): void {
  const outside = fieldsOutsideComposableDocument(document);
  if (outside.length > 0)
    throw new Error(
      "This exchange's settings include fields this app does not export " +
        `to the command line: ${outside.join(", ")}. ` +
        IMPORT_AGAIN_THEN_EXPORT,
    );
}

/**
 * Compose the exchange-file document the export holds: the stored document
 * with a webrtc `role` set from the record's `side` and, when the record holds
 * a max-age policy, an `authentication` block holding it, and the exchange's
 * own relay settings and registrar. Returns the schema's parse
 * result rather than the assembled input, matching `assembleExchangeSpec`'s
 * discipline, so a value the exchange-file schema would not accept fails
 * here rather than at the operator's first scheduled run.
 *
 * @throws {ManagedRelayUrlHeldError} if a relay url holds the record's runs,
 *   which the command line refuses.
 * @throws {Error} if the stored connection holds a field or a literal
 *   credential the app does not hold, a webrtc record holds no side, the
 *   stored document holds an `authentication` block, it holds a top-level
 *   field the app does not compose, the exchange's own relays hold a url a
 *   credential may be written in, or the record's runs register at a relay
 *   registrar and those relays name no TURN url.
 * @throws {ZodError} if the composed document fails exchange-file validation.
 */
function composeCronExportDocument(
  record: ManagedExchangeRecord,
  build: () => DefaultRelayBuild,
): ExchangeSpec {
  refuseManagedRelayUrlHold(record);
  const connection = heldConnectionOrRefuse(record);
  assertNoStoredAuthentication(record.exchangeFile);
  const identityFile = exportedIdentityFile(record);
  const document = ExchangeSpecSchema.parse({
    ...record.exchangeFile,
    ...(identityFile !== undefined && record.exchangeFile.signing !== undefined
      ? {
          signing: {
            ...record.exchangeFile.signing,
            identityFile: identityFile.path,
          },
        }
      : {}),
    connection: exportedConnection(connection, record, build),
    ...(record.tokenMaxAgeDays !== undefined
      ? { authentication: { tokenMaxAgeDays: record.tokenMaxAgeDays } }
      : {}),
  });
  assertComposableDocumentFields(document);
  return document;
}

/**
 * The identity file an export of `record` names, where it signs with a
 * browser identity: the path its document already states, or the file name
 * this browser offers the identity's file under, which the identity's
 * certificate makes the file name of the terms' own party.
 */
function exportedIdentityFile(
  record: ManagedExchangeRecord,
): ManagedExportedIdentityFile | undefined {
  const { signing, linkageTerms } = record.exchangeFile;
  const fingerprint = managedSigningFingerprint(record);
  if (signing === undefined || fingerprint === undefined) return undefined;
  if (signing.identityFile !== undefined)
    return { path: signing.identityFile, from: "configuration", fingerprint };
  return {
    path: signingIdentityFileName(linkageTerms.identity ?? ""),
    from: "browser",
    fingerprint,
  };
}

/** The units above seconds a `--peer-timeout` value is written in, largest
 * first. */
const PEER_TIMEOUT_UNITS: ReadonlyArray<[string, number]> = [
  ["h", 3600],
  ["m", 60],
];

/** `seconds`, a whole number, as the CLI's `<int><unit>` duration in the
 * largest unit that states it exactly. */
function durationFlagValue(seconds: number): string {
  if (!Number.isInteger(seconds))
    throw new Error(
      `This exchange's run window is ${seconds} seconds, and the command ` +
        "line waits only a whole number of seconds. Change the schedule's " +
        "run window, and then export again.",
    );
  for (const [unit, size] of PEER_TIMEOUT_UNITS)
    if (seconds % size === 0) return `${seconds / size}${unit}`;
  return `${seconds}s`;
}

/**
 * The `alcove exchange` invocation the export runs: a log appended in the
 * folder, and on a record with an agreed schedule, a wait for the partner as
 * long as the agreed window, so a run started at the window's open gives up
 * when it closes. `keyFileName` is the key file exported beside the
 * configuration, absent where the operator's own is at the CLI's default.
 */
function exportedExchangeArgv(
  schedule: ManagedExchangeSchedule | undefined,
  keyFileName: string | undefined,
): Array<string> {
  return [
    "alcove",
    "exchange",
    `--log-file=${HANDOFF_LOG_FILE_NAME}`,
    ...(keyFileName !== undefined ? [`--key-file=${keyFileName}`] : []),
    ...(schedule !== undefined
      ? [`--peer-timeout=${durationFlagValue(schedule.windowSeconds)}`]
      : []),
    CRON_EXPORT_INPUT_FILE_NAME,
    CRON_EXPORT_OUTPUT_FOLDER,
  ];
}

/**
 * Compose a managed record's configuration half: the `alcove.yaml` file and
 * the command that runs it. Writes nothing, and is available to every stored
 * record -- including a configuration-only one, whose key file stayed with the
 * machine that runs it and which has no key half to compose.
 *
 * The emitted command is `alcove exchange`'s real invocation --
 * `[options] INPUT_FILE [OUTPUT_FOLDER]`, with the config and key read at their
 * defaults (`apps/cli/src/commands/exchange.ts`) and the options
 * {@link exportedExchangeArgv} adds.
 *
 * @throws {ManagedRelayUrlHeldError} if a relay url holds the record's runs.
 * @throws {Error} if the record's stored connection holds a field or a
 *   literal credential the app does not hold, its stored document holds an
 *   `authentication` block or a top-level field the app does not compose, or
 *   its runs register at a relay registrar and its own relays name no TURN url.
 * @throws {ZodError} if the composed document fails exchange-file validation.
 */
export function composeManagedCronExportConfig(
  record: ManagedExchangeRecord,
): ManagedCommandLineConfig {
  return composeCommandLineConfig(record, undefined, defaultRelayBuild);
}

/** Whether a run of `record` here uses a default relay url that a
 * command-line run of `exported` does not list. */
function leavesOutDefaultRelay(
  record: ManagedExchangeRecord,
  exported: ConnectionConfig,
  build: () => DefaultRelayBuild,
): boolean {
  if (exported.channel !== "webrtc") return false;
  const used = defaultRelayUrlsUsed(record, exported, build);
  const listed = selectRunRelay(exported);
  return (
    (used.turn !== undefined &&
      !(listed.turn ?? []).some(({ url }) => url === used.turn)) ||
    (used.websocket !== undefined &&
      !(listed.websocket ?? []).some(({ url }) => url === used.websocket))
  );
}

/** {@link composeManagedCronExportConfig}, its command naming `keyFileName`
 * where a key file is exported beside it. */
function composeCommandLineConfig(
  record: ManagedExchangeRecord,
  keyFileName: string | undefined,
  build: () => DefaultRelayBuild,
): ManagedCommandLineConfig {
  const document = composeCronExportDocument(record, build);
  const argv = exportedExchangeArgv(record.schedule, keyFileName);
  const signingIdentityFile = exportedIdentityFile(record);
  return {
    config: {
      fileName: CRON_EXPORT_CONFIG_FILE_NAME,
      text: serializeExchangeDocument(document),
      mimeType: CRON_EXPORT_CONFIG_MIME,
    },
    connection: document.connection,
    leavesOutDefaultRelay: leavesOutDefaultRelay(
      record,
      document.connection,
      build,
    ),
    command: shellJoinCommand(argv),
    argv,
    bindPaths: bindPathsIn(document),
    ...(signingIdentityFile !== undefined ? { signingIdentityFile } : {}),
  };
}

/**
 * Compose a managed record into the CLI's two files and the command that runs
 * them: the configuration half above, plus the key file. The record is read,
 * never written, and no marker or download is involved. The record type is
 * the runnable one, so the key half cannot be asked of a record that holds no
 * secret. `build` is the default relay this build names.
 *
 * @throws {ManagedRelayUrlHeldError} if a relay url holds the record's runs.
 * @throws {Error} if the record's stored connection holds a field or a
 *   literal credential the app does not hold, its stored document holds an
 *   `authentication` block or a top-level field the app does not compose, its
 *   runs register at a relay registrar and its own relays name no TURN url, or a
 *   re-invite left its relay key registration pending.
 * @throws {ZodError} if the composed document fails exchange-file validation.
 */
export function composeManagedCronExport(
  record: RunnableManagedExchangeRecord,
  build: () => DefaultRelayBuild = defaultRelayBuild,
): ManagedCronExport {
  assertNoReinviteRegistrationPending(record);
  const commandLine = composeCommandLineConfig(
    record,
    CRON_EXPORT_KEY_FILE_NAME,
    build,
  );
  const keyFields = keyFileFieldsFromRecord(record);
  return {
    ...commandLine,
    key: {
      fileName: CRON_EXPORT_KEY_FILE_NAME,
      text: serializeKeyFile(keyFields),
      mimeType: CRON_EXPORT_KEY_MIME,
    },
  };
}
