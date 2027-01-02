/**
 * The well-formed settings of an `alcove.yaml` a run does not use, each with
 * the line a run warns with and `alcove check` reports. A setting no run can
 * use is refused instead (`@alcove/exchange-file/unusableSettings`).
 *
 * Messages are composed raw, with private key material redacted from each name
 * the file writes; {@link shownWarning} escapes one for display.
 */

import type { CheckWarning } from "@alcove/cli-contract";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { KeyStoreConfig } from "@alcove/exchange-file/keyStore";
import { serverProvisionOf } from "@alcove/exchange-file/serverProvision";
import {
  SFTP_ALGORITHMS_ALLOWED_SUBKEYS,
  SFTP_PROVIDER_OPTIONS_ALLOWLIST,
  unrestrictedSftpAlgorithmKinds,
  unusedSftpProviderOptions,
} from "@alcove/connection-settings/sftpProviderOptions";
import {
  nodeAtPath,
  settingAsWritten,
} from "@alcove/document-schema/unreadKeys";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  isDisclosedToPartner,
  type Metadata,
} from "@alcove/linkage-terms/metadata";
import { providerOptionName } from "@alcove/party-files/configFilePaths";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import { keyStoreWords, type KeyStoreKind } from "../keyStoreWords";
import { listedColumnNames } from "../run/notices";

const PROVIDER_OPTIONS = "connection.provider_options";
const PROVISION = "connection.server.provision";
const PAYLOAD_SEND = "linkage_terms.payload.send";
const ALLOWED_BLANK_COLUMNS = "allowed_blank_columns";
const METADATA = "metadata";

/** `message` as a terminal shows it. */
export function shownWarning(message: string): string {
  return redactAndSanitizeForDisplay(message, {
    maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  });
}

/** Warn of each of `unused` on `log`, one line each. */
export function warnUnusedSettings(
  unused: readonly CheckWarning[],
  log: { warn: (message: string) => void },
): void {
  for (const { message } of unused) log.warn(shownWarning(message));
}

/** The `fields` of the `authentication` block, each by its snake_case `key` and
 * as `written`, that a run takes from its key store of `kind` instead. */
export function unusedAuthentication(
  fields: ReadonlyArray<{ key: string; written: string }>,
  kind: KeyStoreKind,
): CheckWarning[] {
  const { noun } = keyStoreWords(kind);
  return fields.map(({ key, written }) => {
    const setting = `authentication.${written}`;
    return {
      setting,
      message:
        key === "shared_secret"
          ? `${setting} is not used: the run takes the shared secret from ` +
            `the ${noun}. Remove it from the config file: anyone with a ` +
            "copy of that file can read it."
          : `${setting} is not used: the run takes the expiration date from ` +
            `the ${noun}. Remove it from the config file.`,
    };
  });
}

/** Warn on `log` of the `authentication` `fields` a run ignores
 * ({@link unusedAuthentication}) in a configuration naming `keyStore`. */
export function warnUnusedAuthentication(
  fields: Parameters<typeof unusedAuthentication>[0],
  keyStore: KeyStoreConfig | undefined,
  log: { warn: (message: string) => void },
): void {
  const kind = keyStore === undefined ? "file" : "vault";
  warnUnusedSettings(unusedAuthentication(fields, kind), log);
}

function unusedProviderOptions(
  connection: ConnectionConfig,
  document: unknown,
): CheckWarning[] {
  if (connection.channel === "filedrop") return [];
  const { providerOptions } = connection;
  if (connection.channel === "webrtc") {
    if (Object.keys(providerOptions ?? {}).length === 0) return [];
    const setting =
      settingAsWritten(document, ["connection", "providerOptions"]) ??
      PROVIDER_OPTIONS;
    return [
      {
        setting,
        message:
          `${setting} is not used on a webrtc connection: the run connects ` +
          "without it. Remove it.",
      },
    ];
  }
  const unused = unusedSftpProviderOptions(providerOptions).map((path) => {
    const setting = redactPrivateKeyMaterial(
      path.reduce(providerOptionName, PROVIDER_OPTIONS),
    );
    const used =
      path.length > 1
        ? [...SFTP_ALGORITHMS_ALLOWED_SUBKEYS]
        : [...SFTP_PROVIDER_OPTIONS_ALLOWLIST.keys()];
    return {
      setting,
      message:
        `${setting} is not used: the run connects without it. Remove it, or ` +
        `use one of ${used.join(", ")}.`,
    };
  });
  const unrestricted = unrestrictedSftpAlgorithmKinds(providerOptions).map(
    (kind) => {
      const setting = `${PROVIDER_OPTIONS}.algorithms.${kind}`;
      return {
        setting,
        message:
          `${setting} narrows nothing: the run offers the SFTP library's ` +
          "default algorithms of this kind. List the algorithms to offer, or " +
          "remove it.",
      };
    },
  );
  return [...unused, ...unrestricted];
}

/**
 * The settings a run on `connection` does not use, named as `document`, the
 * configuration it came from, writes them. A setting a flag can give is judged
 * only where the document writes it.
 */
export function unusedConnectionSettings(
  connection: ConnectionConfig,
  document?: unknown,
): CheckWarning[] {
  const unused = unusedProviderOptions(connection, document);
  if (serverProvisionOf(connection)?.mode === "create")
    unused.push({
      setting: PROVISION,
      message:
        `${PROVISION} does nothing with mode: create: the run calls no ` +
        "endpoint and uses the server in connection.server. Remove the whole " +
        "block.",
    });
  if (connection.channel === "webrtc") {
    if (connection.server.username !== undefined)
      unused.push({
        setting: "connection.server.username",
        message:
          "connection.server.username is not used on a webrtc connection: " +
          "the coordination server takes no username. Remove it. If that " +
          "server needs a key, set connection.server.key.",
      });
    return unused;
  }
  const options = ["connection", "options"];
  const setting = settingAsWritten(document, [
    ...options,
    "ignoreFilesOlderThanMs",
  ]);
  if (
    setting !== undefined &&
    connection.options?.retainFiles !== true &&
    // `--no-retain-files` leaves the setting unused for its one run.
    nodeAtPath(document, [...options, "retainFiles"]) !== true
  )
    unused.push({
      setting,
      message:
        `${setting} is not used: the run does not keep exchange files, so it ` +
        "ignores none by age. Remove it, or set " +
        "connection.options.retain_files to true.",
    });
  return unused;
}

/** The columns `document` lists more than once in `payload.send`, which the
 * parse reads once. */
export function repeatedPayloadSend(document: unknown): CheckWarning[] {
  const root = document as Record<
    string,
    Pick<LinkageTerms, "payload"> | undefined
  >;
  const terms = root["linkage_terms"] ?? root["linkageTerms"];
  const names = (terms?.payload?.send ?? []).map(({ name }) => name);
  const repeated = names.filter((name, index) => names.indexOf(name) !== index);
  if (repeated.length === 0) return [];
  return [
    {
      setting: PAYLOAD_SEND,
      message:
        `${PAYLOAD_SEND} lists a column more than once, and the run reads ` +
        "it once. Remove the repeated entry. Listed again: " +
        `${listedColumnNames([...new Set(repeated)])}.`,
    },
  ];
}

/** The columns `metadata` marks `is_payload: true` that a run does not send,
 * since their role is `ignored`. */
export function ignoredColumnsMarkedSent(
  metadata: Metadata | undefined,
): CheckWarning[] {
  const unsent = (metadata ?? [])
    .filter((column) => column.isPayload && !isDisclosedToPartner(column))
    .map(({ name }) => name);
  if (unsent.length === 0) return [];
  return [
    {
      setting: METADATA,
      message:
        `${METADATA} has is_payload: true on a column with role: ignored, ` +
        "and the run does not send it. To send it, set its role to payload. " +
        "To keep it back, set is_payload to false. Not sent: " +
        `${listedColumnNames(unsent)}.`,
    },
  ];
}

/** The columns `payload.send` of `terms` lists that the input's `columns` do
 * not hold. */
export function payloadSendNotInInput(
  terms: Partial<Pick<LinkageTerms, "payload">> | undefined,
  columns: readonly string[],
): CheckWarning[] {
  const present = new Set(columns);
  const missing = (terms?.payload?.send ?? [])
    .map(({ name }) => name)
    .filter((name) => !present.has(name));
  if (missing.length === 0) return [];
  return [
    {
      setting: PAYLOAD_SEND,
      message:
        `${PAYLOAD_SEND} lists a column the input file does not have, and ` +
        "the run does not send it. Correct the name, or remove the entry. " +
        `Not in the input file: ${listedColumnNames(missing)}.`,
    },
  ];
}

/** The columns `allowed_blank_columns` lists that the input's `columns` do not
 * hold. */
export function allowedBlankNotInInput(
  allowed: readonly string[] | undefined,
  columns: readonly string[],
): CheckWarning[] {
  const present = new Set(columns);
  const missing = (allowed ?? []).filter((name) => !present.has(name));
  if (missing.length === 0) return [];
  return [
    {
      setting: ALLOWED_BLANK_COLUMNS,
      message:
        `${ALLOWED_BLANK_COLUMNS} lists a column the input file does not ` +
        "have, and the entry has no effect. Correct the name, or remove the " +
        `entry. Not in the input file: ${listedColumnNames(missing)}.`,
    },
  ];
}
