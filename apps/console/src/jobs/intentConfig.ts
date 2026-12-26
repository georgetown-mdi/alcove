import {
  ExchangeSpecSchema,
  atLowestExchangeFileVersion,
} from "@alcove/core/config/exchangeSpec";
import { mintExchangeSpec } from "@alcove/core/config/exchangeFile";
import { serializeExchangeDocument } from "@alcove/core/config/exchangeDocument";

import { composedSigning } from "@alcove/console-job-api/intentSchemas";

import type { ExchangeFileInput } from "@alcove/core/config/exchangeFile";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";

import type { JobSftpServerEntry } from "@alcove/console-job-api/sftpConnection";

import type {
  JobAcceptanceIntent,
  JobExchangeIntent,
  JobExchangeOptions,
  JobFiledropExchangeIntent,
  JobSftpExchangeIntent,
  JobWebrtcExchangeIntent,
} from "@alcove/console-job-api/intentSchemas";
import type { AuthoredSignalingServer } from "./signalingServer";

/**
 * Compose the `alcove.yaml` a filedrop inviter's mint writes into the working
 * folder for `alcove invite` to run over. `rendezvousPath` is the
 * resolved rendezvous mount; with `outboundRendezvousPath` beside it, the two
 * are a split pair's inbound and outbound legs, composed as
 * `inbound_path`/`outbound_path` in place of `path`. Both are server-side
 * configuration, never a browser-sent string. `identityFile` is the
 * `signing.identity_file` the intent cannot hold, read only under
 * `certificate` mode, so a caller composing an unsigned exchange may omit it.
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "Composed CLI
 * configuration".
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
  return serializeExchangeDocument(
    composeFiledropConfigSpec(
      intent,
      rendezvousPath,
      outboundRendezvousPath,
      identityFile,
    ),
  );
}

/** The validated spec {@link composeConfigDocument} serializes. */
function composeFiledropConfigSpec(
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
 * Compose the validated exchange spec an sftp inviter's mint writes, from its
 * settings and the operator-authored server entry.
 *
 * The connection's `server` block is exactly the authored entry, its `@path`
 * credential references verbatim; the intent contributes nothing to it. The
 * spec is assembled directly rather than minted, stated at its lowest format
 * version as the minting path states it. `identityFile` is as in
 * {@link composeConfigDocument}. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Composed CLI configuration".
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
 * acceptor's file is the one `alcove accept` writes ({@link ./acceptChild}).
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

/** {@link composeSftpConfigSpec}'s spec as the `alcove.yaml` an sftp
 * inviter's mint writes into the working folder. */
export function composeSftpConfigDocument(
  intent: JobSftpExchangeIntent,
  serverEntry: JobSftpServerEntry,
  identityFile?: string,
): string {
  return serializeExchangeDocument(
    composeSftpConfigSpec(intent, serverEntry, identityFile),
  );
}

/**
 * The `authentication` block a composed configuration states: the intent's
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
