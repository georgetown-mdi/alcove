/**
 * The well-formed settings of an `alcove.yaml` a run does not use, each with
 * the line a run warns with and `alcove check` reports. A setting no run can
 * use is refused instead (`@alcove/core/config/unusableSettings`).
 *
 * Messages are composed raw, with private key material redacted from each name
 * the file writes; {@link shownWarning} escapes one for display.
 */

import type { CheckWarning } from "@alcove/cli-contract";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import {
  SFTP_ALGORITHMS_ALLOWED_SUBKEYS,
  SFTP_PROVIDER_OPTIONS_ALLOWLIST,
  unusedSftpProviderOptions,
} from "@alcove/core/config/sftpProviderOptions";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { providerOptionName } from "@alcove/party-files/configFilePaths";
import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import { keyStoreWords, type KeyStoreKind } from "../keyStoreWords";
import { listedColumnNames } from "../run/notices";

const PROVIDER_OPTIONS = "connection.provider_options";
const PAYLOAD_SEND = "linkage_terms.payload.send";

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

/** The fields of the `authentication` block among `keys`, in snake_case, that
 * a run takes from its key store of `kind` and not from the configuration. */
export function unusedAuthentication(
  keys: readonly string[],
  kind: KeyStoreKind,
): CheckWarning[] {
  const { noun } = keyStoreWords(kind);
  return keys.map((key) => {
    const setting = `authentication.${key}`;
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

function unusedProviderOptions(connection: ConnectionConfig): CheckWarning[] {
  if (connection.channel === "filedrop") return [];
  const { providerOptions } = connection;
  if (connection.channel === "webrtc")
    return Object.keys(providerOptions ?? {}).length === 0
      ? []
      : [
          {
            setting: PROVIDER_OPTIONS,
            message:
              `${PROVIDER_OPTIONS} is not used on a webrtc connection: the ` +
              "run connects without it. Remove it.",
          },
        ];
  return unusedSftpProviderOptions(providerOptions).map((path) => {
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
}

/** The settings of `connection` a run on it does not use. */
export function unusedConnectionSettings(
  connection: ConnectionConfig,
): CheckWarning[] {
  const unused = unusedProviderOptions(connection);
  if (connection.channel === "webrtc") {
    if (connection.server.username !== undefined)
      unused.push({
        setting: "connection.server.username",
        message:
          "connection.server.username is not used on a webrtc connection: " +
          "the coordination server takes no username. Remove it. If that " +
          "server needs a key, set connection.server.key.",
      });
  } else if (
    connection.options?.ignoreFilesOlderThanMs !== undefined &&
    connection.options.retainFiles !== true
  )
    unused.push({
      setting: "connection.options.ignore_files_older_than_ms",
      message:
        "connection.options.ignore_files_older_than_ms is not used: the run " +
        "does not keep exchange files, so it ignores none by age. Remove it, " +
        "or set connection.options.retain_files to true.",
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
