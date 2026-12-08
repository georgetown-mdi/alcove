import { stringify as stringifyYaml } from "yaml";

import {
  ExchangeSpecSchema,
  atLowestExchangeFileVersion,
  mintExchangeSpec,
  serializeExchangeDocument,
  snakeizeKeys,
} from "@alcove/core";

import { composedSigning } from "@jobContract/intentSchemas";

import type {
  ExchangeFileInput,
  ExchangeSpec,
  FileSyncOptions,
} from "@alcove/core";

import type { JobSftpServerEntry } from "@jobContract/sftpConnection";

import type {
  JobAcceptanceIntent,
  JobCommandLineSftpServer,
  JobExchangeIntent,
  JobExchangeOptions,
  JobFiledropExchangeIntent,
  JobSftpExchangeIntent,
  JobWebrtcExchangeIntent,
} from "@jobContract/intentSchemas";
import type { AuthoredSignalingServer } from "./signalingServer";

/**
 * Compose the CLI config document (snake_case YAML the CLI loads verbatim) from a
 * validated filedrop {@link JobExchangeIntent}. `rendezvousPath` is the
 * resolved rendezvous mount; with `outboundRendezvousPath` beside it, the two
 * are a split pair's inbound and outbound legs, composed as
 * `inbound_path`/`outbound_path` in place of `path`. Both are server-side
 * configuration, never a browser-sent string. `identityFile` is the
 * `signing.identity_file` the intent cannot hold, read only under
 * `certificate` mode, so a caller composing an unsigned exchange may omit it.
 * Contract: docs/spec/SERVER_JOB_API.md, "Composed CLI configuration".
 *
 * `include_own_columns` is forwarded verbatim: a local output-composition
 * setting the CLI reads when it writes this party's result file, adding nothing
 * to what the partner is sent. The schema refuses it beside a count-only
 * algorithm, so an intent pairing the two fails here rather than at the run.
 */
export function composeConfigDocument(
  intent: JobFiledropExchangeIntent,
  rendezvousPath: string,
  outboundRendezvousPath?: string,
  identityFile?: string,
): string {
  return stringifyYaml(
    snakeizeKeys(
      composeFiledropConfigSpec(
        intent,
        rendezvousPath,
        outboundRendezvousPath,
        identityFile,
      ),
    ),
  );
}

/**
 * The validated spec {@link composeConfigDocument} serializes. Exported as the
 * spec beside {@link composeSftpConfigSpec} so a caller that merges this
 * composition with another document, or renders it through a different writer,
 * reads the same composition rather than re-parsing its text.
 */
export function composeFiledropConfigSpec(
  intent: JobFiledropExchangeIntent,
  rendezvousPath: string,
  outboundRendezvousPath?: string,
  identityFile?: string,
): ExchangeSpec {
  const options = intentOptionsToFileSyncOptions(intent.options);
  const {
    metadata,
    standardization,
    expectedPartnerDeduplicate,
    retentionDisposition,
    includeOwnColumns,
    includeMatchingKey,
    csvDelimiter,
  } = intent;
  const signing = composedSigning(intent, identityFile);
  const authentication = composedAuthentication(intent);
  const fileInput: ExchangeFileInput = {
    connection: {
      channel: "filedrop",
      ...(outboundRendezvousPath === undefined
        ? { path: rendezvousPath }
        : {
            inboundPath: rendezvousPath,
            outboundPath: outboundRendezvousPath,
          }),
      ...(options !== undefined ? { options } : {}),
    },
    linkageTerms: intent.linkageTerms,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate }
      : {}),
    ...(signing !== undefined ? { signing } : {}),
    ...(retentionDisposition !== undefined ? { retentionDisposition } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  };
  const minted = mintExchangeSpec(fileInput);
  return authentication === undefined
    ? minted
    : ExchangeSpecSchema.parse({ ...minted, authentication });
}

/**
 * Compose the validated exchange spec an sftp job runs under, from a validated
 * sftp intent and the operator-authored server entry. Exported as the spec
 * rather than only the serialized document so the mount load can measure which
 * document fields this composition emits at all, instead of restating them
 * ({@link ./configLoad}).
 *
 * The connection's `server` block is exactly the authored entry, its `@path`
 * credential references verbatim; the intent contributes nothing to it. The
 * spec is assembled directly rather than minted, stated at its lowest format
 * version as the minting path states it. `identityFile` is as in
 * {@link composeConfigDocument}. Contract: docs/spec/SERVER_JOB_API.md,
 * "Composed CLI configuration".
 */
export function composeSftpConfigSpec(
  intent: JobSftpExchangeIntent,
  serverEntry: JobSftpServerEntry,
  identityFile?: string,
): ExchangeSpec {
  const options = intentOptionsToFileSyncOptions(intent.options);
  return assembledConfigSpec(
    intent,
    {
      channel: "sftp",
      server: serverEntry,
      ...(options !== undefined ? { options } : {}),
    },
    identityFile,
  );
}

/**
 * Compose the validated exchange spec an inviter's webrtc job runs under,
 * which `alcove invite` mints over: the connection dials the operator-authored
 * coordination server as the `inviter`, and states the console's own relay,
 * where one is set, as `turn` entries holding only a url, whose credential the
 * run mints from the shared secret, its WebSocket relay as `websocket_relay`,
 * and its registrar as `relay_registrar`; the invitation names those urls as
 * `alcove invite` names them. The intent's `allowedRelays` are stated as
 * `allowed_relays`, so a later run of the file in the working folder lists
 * the same relays. Every other block is composed as on the sftp path. An
 * acceptor's file is the one `alcove accept` writes
 * ({@link acceptanceConfigurationEdits}).
 */
function composeWebrtcConfigSpec(
  intent: JobWebrtcExchangeIntent & { side: "inviter" },
  signalingServer: AuthoredSignalingServer,
  identityFile?: string,
): ExchangeSpec {
  const options = intentOptionsToFileSyncOptions(intent.options);
  const { host, port, path, secure, ownRelay: inviterRelay } = signalingServer;
  return assembledConfigSpec(
    intent,
    {
      channel: "webrtc",
      server: {
        host,
        ...(port !== undefined ? { port } : {}),
        path,
        ...(secure ? {} : { secure: false }),
      },
      role: intent.side,
      ...(inviterRelay?.turn !== undefined
        ? { turn: inviterRelay.turn.map((url) => ({ url })) }
        : {}),
      ...(inviterRelay?.relayRegistrar !== undefined
        ? { relayRegistrar: inviterRelay.relayRegistrar }
        : {}),
      ...(inviterRelay?.websocket !== undefined
        ? { websocketRelay: inviterRelay.websocket }
        : {}),
      ...(intent.allowedRelays !== undefined
        ? { allowedRelays: intent.allowedRelays }
        : {}),
      ...(options !== undefined ? { options } : {}),
    },
    identityFile,
  );
}

/** {@link composeWebrtcConfigSpec}'s spec as the document `alcove invite`
 * writes, guidance comments included, since it is written into the working
 * folder for the command line to run again. */
export function composeWebrtcConfigDocument(
  intent: JobWebrtcExchangeIntent & { side: "inviter" },
  signalingServer: AuthoredSignalingServer,
  identityFile?: string,
): string {
  return serializeExchangeDocument(
    composeWebrtcConfigSpec(intent, signalingServer, identityFile),
  );
}

/** A key of `alcove.yaml`, as its snake_case path, and the value set there. */
export interface ConfigurationEdit {
  path: ReadonlyArray<string>;
  value: unknown;
}

/**
 * The connection an acceptance's run uses, as the console holds it: the
 * coordination server, the operator-authored SFTP connection, or the mounted
 * shared folder (a split pair's inbound and outbound legs where
 * `outboundRendezvousPath` is set).
 */
export type AcceptedConnection =
  | { channel: "webrtc"; signalingServer: AuthoredSignalingServer }
  | { channel: "sftp"; serverEntry: JobSftpServerEntry }
  | {
      channel: "filedrop";
      rendezvousPath: string;
      outboundRendezvousPath?: string;
    };

/**
 * The edits an acceptance makes to the `alcove.yaml` `alcove accept` wrote:
 * each of this party's choices the command takes no flag for, at the key the
 * console's own composition states it under (connection options and the
 * signing block one key each, so an option the operator left unset, and the
 * inviter's fingerprint `alcove accept` pinned, keep what the CLI wrote), and
 * the connection the console holds where the invitation's endpoint cannot
 * state it. On webrtc that is `connection.server.secure: false` for a
 * coordination server with no TLS; on sftp the whole `connection.server`
 * block, the authored entry with its `@path` credential references, in place
 * of the block whose credentials `alcove accept` leaves for the operator; on
 * filedrop the mounted folders, in place of the folder names or paths the
 * invitation states.
 * The label and the delimiter are flags ({@link ./acceptChild}), and a choice
 * the intent leaves unset is no edit, so the file keeps what the CLI wrote.
 * `identityFile` is as in {@link composeConfigDocument}.
 */
export function acceptanceConfigurationEdits(
  intent: JobAcceptanceIntent,
  connection: AcceptedConnection,
  identityFile?: string,
): Array<ConfigurationEdit> {
  const options = intentOptionsToFileSyncOptions(intent.options);
  const signing = composedSigning(intent, identityFile);
  const choices: Array<[ReadonlyArray<string>, unknown]> = [
    [["linkage_terms", "deduplicate"], intent.deduplicate],
    [["metadata"], intent.metadata],
    [["standardization"], intent.standardization],
    [["include_own_columns"], intent.includeOwnColumns],
    [["include_matching_key"], intent.includeMatchingKey],
    [["retention_disposition"], intent.retentionDisposition],
    [["authentication", "token_max_age_days"], intent.tokenMaxAgeDays],
    // One key each, so the pin `alcove accept` wrote from the invitation is
    // kept unless the operator entered one of their own.
    [["signing", "mode"], signing?.mode],
    [["signing", "identity_file"], signing?.identityFile],
    [["signing", "partner_fingerprint"], signing?.partnerFingerprint],
    ...acceptedConnectionChoices(intent, connection),
    ...Object.entries(
      snakeizeKeys(options ?? {}) as Record<string, unknown>,
    ).map(([key, value]): [ReadonlyArray<string>, unknown] => [
      ["connection", "options", key],
      value,
    ]),
  ];
  return choices
    .filter(([, value]) => value !== undefined)
    .map(([path, value]) => ({ path, value: snakeizeKeys(value) }));
}

/** The connection keys {@link acceptanceConfigurationEdits} sets, by channel. */
function acceptedConnectionChoices(
  intent: JobAcceptanceIntent,
  connection: AcceptedConnection,
): Array<[ReadonlyArray<string>, unknown]> {
  switch (connection.channel) {
    case "webrtc":
      return [
        [
          ["connection", "allowed_relays"],
          intent.channel === "webrtc" ? intent.allowedRelays : undefined,
        ],
        [
          ["connection", "server", "secure"],
          connection.signalingServer.secure ? undefined : false,
        ],
      ];
    case "sftp":
      return [[["connection", "server"], connection.serverEntry]];
    case "filedrop":
      return connection.outboundRendezvousPath === undefined
        ? [[["connection", "path"], connection.rendezvousPath]]
        : [
            [["connection", "inbound_path"], connection.rendezvousPath],
            [
              ["connection", "outbound_path"],
              connection.outboundRendezvousPath,
            ],
          ];
  }
}

/**
 * The spec an sftp invitation for the operator's own command-line run is
 * minted over: `server` names only where the server is, so the connection
 * has no username or credential until the operator adds them. Every other
 * block is composed as {@link composeSftpConfigSpec} composes it.
 */
export function composeCommandLineSftpConfigSpec(
  intent: JobSftpExchangeIntent,
  server: JobCommandLineSftpServer,
  identityFile?: string,
): ExchangeSpec {
  const options = intentOptionsToFileSyncOptions(intent.options);
  return assembledConfigSpec(
    intent,
    {
      channel: "sftp",
      server: {
        host: server.host,
        ...(server.path !== undefined ? { path: server.path } : {}),
      },
      ...(options !== undefined ? { options } : {}),
    },
    identityFile,
  );
}

/** The spec `connection` and the intent's own blocks compose, validated
 * through core's {@link ExchangeSpecSchema}. */
function assembledConfigSpec(
  intent: Exclude<JobExchangeIntent, JobAcceptanceIntent>,
  connection: ExchangeSpec["connection"],
  identityFile: string | undefined,
): ExchangeSpec {
  const {
    metadata,
    standardization,
    expectedPartnerDeduplicate,
    retentionDisposition,
    includeOwnColumns,
    includeMatchingKey,
    csvDelimiter,
  } = intent;
  const signing = composedSigning(intent, identityFile);
  const authentication = composedAuthentication(intent);
  const assembled: ExchangeSpec = {
    connection,
    linkageTerms: intent.linkageTerms,
    ...(metadata !== undefined ? { metadata } : {}),
    ...(standardization !== undefined ? { standardization } : {}),
    ...(expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate }
      : {}),
    ...(authentication !== undefined ? { authentication } : {}),
    ...(signing !== undefined ? { signing } : {}),
    ...(retentionDisposition !== undefined ? { retentionDisposition } : {}),
    ...(includeOwnColumns !== undefined ? { includeOwnColumns } : {}),
    ...(includeMatchingKey !== undefined ? { includeMatchingKey } : {}),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
  };
  return ExchangeSpecSchema.parse(atLowestExchangeFileVersion(assembled));
}

/**
 * The sftp config document: {@link composeSftpConfigSpec}'s validated spec under
 * the same snakeize + yaml discipline `mintExchangeFile` uses.
 */
export function composeSftpConfigDocument(
  intent: JobSftpExchangeIntent,
  serverEntry: JobSftpServerEntry,
  identityFile?: string,
): string {
  return stringifyYaml(
    snakeizeKeys(composeSftpConfigSpec(intent, serverEntry, identityFile)),
  );
}

/**
 * The `authentication` block a run's configuration states: the intent's
 * max-age policy alone, or no block at all. The shared secret and its
 * `expires` belong to the key file, so neither is representable here. The
 * run's CLI reads the policy as a command-line run does: it stamps the rotated
 * secret's `expires` from it, and a later run refuses that secret once the
 * instant has passed.
 */
function composedAuthentication(
  intent: JobExchangeIntent,
): ExchangeSpec["authentication"] {
  return intent.tokenMaxAgeDays === undefined
    ? undefined
    : { tokenMaxAgeDays: intent.tokenMaxAgeDays };
}

/**
 * Serialize the CLI key file body. Only the shared secret is written; no
 * `expires` is stamped, so a job whose key file the console writes holds no
 * invitation-token lifetime of its own. A webrtc inviter's key file is the
 * one `alcove invite` wrote, with the invitation's `expires`.
 *
 * @throws {Error} for an intent stating no secret -- a run of the opened
 *   configuration, which uses the key file beside it and composes none.
 */
export function composeKeyFileDocument(intent: JobExchangeIntent): string {
  if (intent.sharedSecret === undefined)
    throw new Error("a key file was composed for an intent stating no secret");
  return JSON.stringify({ sharedSecret: intent.sharedSecret });
}

/**
 * Narrow the intent's tuning subset into a {@link FileSyncOptions}. Returns
 * undefined when no option was set, so the composed connection omits the
 * block entirely rather than holding an empty object.
 */
function intentOptionsToFileSyncOptions(
  options: JobExchangeOptions | undefined,
): FileSyncOptions | undefined {
  if (options === undefined) return undefined;
  const entries = Object.entries(options).filter(
    ([, value]) => value !== undefined,
  );
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}
