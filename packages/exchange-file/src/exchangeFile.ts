import { stringify as stringifyYaml } from "yaml";

import {
  EXCHANGE_FILE_VERSION_POLICY,
  ExchangeSpecSchema,
  atLowestExchangeFileVersion,
} from "./exchangeSpec.ts";
import type {
  FormatInfoBlock,
  FormatVersionPolicy,
} from "@alcove/document-schema/formatVersion";
import type { ExchangeSpec } from "./exchangeSpec.ts";
import type {
  ConnectionConfig,
  FileSyncOptions,
} from "@alcove/connection-settings/connection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { SigningConfig } from "@alcove/signing/signing";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { PLACEHOLDER_SSH_USERNAME } from "./endpointProducer.ts";
import { WebRTCEndpointSchema } from "./invitation.ts";
import type { WebRTCEndpoint } from "./invitation.ts";

// --- Locator-only connection description -------------------------------------

/**
 * The SFTP locator of a web-composed exchange config: where the rendezvous
 * is, never how to authenticate to it. No credential field is representable
 * (docs/spec/EXCHANGE_FILE.md#mint-layer-guarantees).
 */
interface SftpExchangeLocator {
  channel: "sftp";
  host: string;
  /** The exchange-spec schema validates the range. */
  port?: number;
  /** Shared mode; mutually exclusive with the split pair. */
  path?: string;
  /** Peer-written directory; set together with {@link outboundPath}. */
  inboundPath?: string;
  /** Self-written directory; set together with {@link inboundPath}. */
  outboundPath?: string;
  options?: FileSyncOptions;
}

/**
 * The file-drop locator: the shared directory or the split pair. No host or
 * credential is representable.
 */
interface FiledropExchangeLocator {
  channel: "filedrop";
  /** Shared mode; mutually exclusive with the split pair. */
  path?: string;
  /** Peer-written directory; set together with {@link outboundPath}. */
  inboundPath?: string;
  /** Self-written directory; set together with {@link inboundPath}. */
  outboundPath?: string;
  options?: FileSyncOptions;
}

/**
 * The credential-free WebRTC locator: the invitation's {@link WebRTCEndpoint}.
 * The full webrtc connection block can include credentials, so the guarantee is
 * that {@link connectionFromLocator} expands only these fields and
 * {@link WebRTCEndpointSchema} rejects any other.
 */
export type WebRTCExchangeLocator = WebRTCEndpoint;

/**
 * An SFTP connection as a downloadable exchange config states it: the locator,
 * and what the composing party knows of its own sign-in. Neither added field is
 * a secret, and neither is in the locator, which the invitation shares. No
 * password or key is representable.
 */
interface SftpExchangeFileConnection extends SftpExchangeLocator {
  /** Absent, the config states {@link PLACEHOLDER_SSH_USERNAME}. */
  username?: string;
  hostKeyFingerprint?: string | string[];
}

/**
 * The credential-free connection a downloadable exchange config is minted
 * from. File-sync channels only: a webrtc exchange is coordinated live.
 */
export type ExchangeFileConnection =
  SftpExchangeFileConnection | FiledropExchangeLocator;

/**
 * Every locator {@link connectionFromLocator} expands, webrtc included for the
 * managed-record composer.
 */
export type ExchangeLocator =
  SftpExchangeLocator | FiledropExchangeLocator | WebRTCExchangeLocator;

// --- Mint --------------------------------------------------------------------

/**
 * A web-composed exchange to mint as a CLI config. The secret is not
 * representable: it travels only in the invitation code.
 */
export interface ExchangeFileInput {
  connection: ExchangeFileConnection;
  linkageTerms: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
  /**
   * The `deduplicate` an accepted invitation declared for the partner's side,
   * which a later `alcove exchange` checks the presented value against. Omit
   * where no invitation was accepted.
   */
  expectedPartnerDeduplicate?: boolean;
  /** See {@link ExchangeSpecAssembly.signing}. */
  signing?: SigningConfig;
  /** See {@link ExchangeSpecAssembly.retentionDisposition}. */
  retentionDisposition?: string;
  /** See {@link ExchangeSpecAssembly.includeOwnColumns}. */
  includeOwnColumns?: OwnColumnSelection;
  /** See {@link ExchangeSpecAssembly.includeMatchingKey}. */
  includeMatchingKey?: boolean;
  /** See {@link ExchangeSpecAssembly.allowedBlankColumns}. */
  allowedBlankColumns?: Array<string>;
  /** See {@link ExchangeSpecAssembly.csvDelimiter}. */
  csvDelimiter?: string;
  /** Notes about the file that no reader acts on. */
  about?: FormatInfoBlock;
}

/** {@link ExchangeFileInput} with the connection already expanded. */
interface ExchangeSpecAssembly {
  connection: ConnectionConfig;
  linkageTerms: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
  /** See {@link ExchangeFileInput.expectedPartnerDeduplicate}. */
  expectedPartnerDeduplicate?: boolean;
  /**
   * This party's receipt-signing block. It names the identity file and contains
   * no secret (`@alcove/signing/signing`). Its paths must exist on the machine that
   * runs the config.
   */
  signing?: SigningConfig;
  /**
   * This party's retention note, recorded verbatim in its own exchange record.
   * Local: never swapped, cross-validated, or hashed into the agreed terms.
   */
  retentionDisposition?: string;
  /**
   * Which of this party's own columns its result file includes
   * (`ownResultColumnNames`, `@alcove/linkage-terms/metadata`). Local like
   * {@link retentionDisposition}. The schema refuses it beside `psi-c`.
   */
  includeOwnColumns?: OwnColumnSelection;
  /**
   * Whether this party's result file ends with the `matched_on_key` column.
   * Local like {@link includeOwnColumns}. The schema refuses `true` beside
   * terms that give this party no matched key to name
   * (`@alcove/linkage-terms/matchingKeyAvailability`).
   */
  includeMatchingKey?: boolean;
  /**
   * The columns of this party's own input that may hold no value in any row
   * though the keys match on them (`blankMatchingColumns`,
   * `@alcove/standardization/blankColumns`). Local like
   * {@link includeOwnColumns}.
   */
  allowedBlankColumns?: Array<string>;
  /**
   * The delimiter this party reads its CSV and writes its result with, or
   * `detect`. Local; omitted means commas. Validated against `csvDelimiter.ts`.
   */
  csvDelimiter?: string;
}

/**
 * Assemble an exchange spec and return the {@link ExchangeSpecSchema} parse
 * result, never the raw input. An absent optional block is an omitted key. The
 * one assembly rule behind the downloadable mint and the web managed record
 * (docs/spec/EXCHANGE_FILE.md#the-artifact-is-the-cli-config-schema).
 *
 * @throws {ZodError} if the assembled spec fails validation.
 */
export function assembleExchangeSpec(
  input: ExchangeSpecAssembly,
): ExchangeSpec {
  const assembled: ExchangeSpec = {
    connection: input.connection,
    linkageTerms: input.linkageTerms,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
    ...(input.standardization !== undefined
      ? { standardization: input.standardization }
      : {}),
    ...(input.expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate: input.expectedPartnerDeduplicate }
      : {}),
    ...(input.signing !== undefined ? { signing: input.signing } : {}),
    ...(input.retentionDisposition !== undefined
      ? { retentionDisposition: input.retentionDisposition }
      : {}),
    ...(input.includeOwnColumns !== undefined
      ? { includeOwnColumns: input.includeOwnColumns }
      : {}),
    ...(input.includeMatchingKey !== undefined
      ? { includeMatchingKey: input.includeMatchingKey }
      : {}),
    ...(input.allowedBlankColumns !== undefined
      ? { allowedBlankColumns: input.allowedBlankColumns }
      : {}),
    ...(input.csvDelimiter !== undefined
      ? { csvDelimiter: input.csvDelimiter }
      : {}),
  };
  return ExchangeSpecSchema.parse(assembled);
}

/**
 * Mint a browser-composed exchange as the snake_case YAML the CLI loads
 * verbatim, with no `authentication` block and an SFTP username the input
 * leaves out written as {@link PLACEHOLDER_SSH_USERNAME}
 * (docs/spec/EXCHANGE_FILE.md#mint-layer-guarantees). No Node imports: the web
 * app consumes this module.
 *
 * @throws {ZodError} if the assembled spec fails validation.
 */
export function mintExchangeFile(input: ExchangeFileInput): string {
  return stringifyYaml(snakeizeKeys(mintExchangeSpec(input)));
}

/**
 * The validated spec {@link mintExchangeFile} serializes: written at the
 * lowest format version its content needs, which it states as
 * `formatVersion`, with each field holding the value an older reader assumes
 * for its absence left out.
 *
 * @param policy the exchange file's version table; this build's by default.
 * @throws {ZodError} if the assembled spec fails validation.
 */
export function mintExchangeSpec(
  input: ExchangeFileInput,
  policy: FormatVersionPolicy = EXCHANGE_FILE_VERSION_POLICY,
): ExchangeSpec {
  const { about, ...fields } = input;
  return ExchangeSpecSchema.parse({
    ...atLowestExchangeFileVersion(
      assembleExchangeSpec({
        ...fields,
        connection: exchangeFileConnection(fields.connection),
      }),
      policy,
    ),
    ...(about !== undefined ? { about } : {}),
  });
}

/** The connection block an exchange config states for `connection`. */
function exchangeFileConnection(
  connection: ExchangeFileConnection,
): ConnectionConfig {
  const expanded = connectionFromLocator(connection);
  if (expanded.channel !== "sftp" || connection.channel !== "sftp")
    return expanded;
  const { username, hostKeyFingerprint } = connection;
  return {
    ...expanded,
    server: {
      ...expanded.server,
      ...(username !== undefined ? { username } : {}),
      ...(hostKeyFingerprint !== undefined ? { hostKeyFingerprint } : {}),
    },
  };
}

/**
 * Expand a credential-free {@link ExchangeLocator} into a
 * {@link ConnectionConfig}; the schema enforces the split-pair rules. A webrtc
 * locator is parsed through {@link WebRTCEndpointSchema} first, so an
 * unexpected key is rejected before only `host`/`port`/`path` and `relay` are
 * copied.
 */
export function connectionFromLocator(
  locator: ExchangeLocator,
): ConnectionConfig {
  if (locator.channel === "webrtc") {
    const endpoint = WebRTCEndpointSchema.parse(locator);
    return {
      channel: "webrtc",
      server: {
        host: endpoint.host,
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...(endpoint.path !== undefined ? { path: endpoint.path } : {}),
      },
      ...(endpoint.relay !== undefined
        ? { invitationRelay: endpoint.relay }
        : {}),
    };
  }
  if (locator.channel === "sftp") {
    return {
      channel: "sftp",
      server: {
        host: locator.host,
        username: PLACEHOLDER_SSH_USERNAME,
        ...(locator.port !== undefined ? { port: locator.port } : {}),
        ...(locator.path !== undefined ? { path: locator.path } : {}),
        ...(locator.inboundPath !== undefined
          ? { inboundPath: locator.inboundPath }
          : {}),
        ...(locator.outboundPath !== undefined
          ? { outboundPath: locator.outboundPath }
          : {}),
      },
      ...(locator.options !== undefined ? { options: locator.options } : {}),
    };
  }
  return {
    channel: "filedrop",
    ...(locator.path !== undefined ? { path: locator.path } : {}),
    ...(locator.inboundPath !== undefined
      ? { inboundPath: locator.inboundPath }
      : {}),
    ...(locator.outboundPath !== undefined
      ? { outboundPath: locator.outboundPath }
      : {}),
    ...(locator.options !== undefined ? { options: locator.options } : {}),
  };
}
