/**
 * What `alcove terms update` and `alcove terms apply` read: the established
 * partnership's configuration and the key store holding the shared secret a
 * terms update is authenticated under. Neither command writes the key.
 * Also the file `alcove terms update` saves a made update to.
 */

import fs from "node:fs";

import { anchoredPath, besideFile } from "@alcove/cli-contract/config-paths";
import { safeParseConnectionRelayUrls } from "@alcove/connection-settings/connection";
import { parseExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { UsageError } from "@alcove/errors/errors";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";

import {
  describeConfigSchemaError,
  loadConfigLinkageSource,
  readConfigDocument,
  type ConfigLinkageSource,
} from "./config";
import { warnUnusedAuthentication } from "./config/unusedSettings";
import { checkKeyFileExpiry, type KeyFile } from "./keyFile";
import type { KeyStore } from "./keyStore";
import { VAULT_RE_INVITE_CLAUSE, type KeyStoreKind } from "./keyStoreWords";
import { parseSensitiveYaml } from "./sensitiveFile";

/** A refusal naming an operator's file, the path marked as theirs. */
function refusalAbout(
  lead: string,
  filePath: string,
  rest: string,
): UsageError {
  const message = messageWithOperatorText`${lead}${operatorSuppliedText(
    filePath,
  )}${rest}`;
  return operatorUsageError(message);
}

/**
 * What a terms update needs an established partnership to have, stated where
 * one of its two files is missing.
 */
const ESTABLISHED_PARTNERSHIP_REMEDY =
  " A terms update changes a partnership already set up with 'alcove " +
  "invite' and 'alcove accept'; run it where that partnership's " +
  "configuration and key file are, or name them with --config-file and " +
  "--key-file.";

/**
 * The linkage terms, metadata, and standardization of the partnership's
 * configuration at `configPath`, read as an invitation minted from it reads
 * them (`loadConfigLinkageSource`). On a `webrtc` connection the relay url
 * lists are read too, and refused as a run refuses them; another channel's
 * block is not read for them, as a run does not.
 *
 * @throws {UsageError} where no file is there or it does not load.
 */
export function readPartnershipTermsSource(
  configPath: string,
): ConfigLinkageSource {
  const source = loadConfigLinkageSource(configPath);
  if (source === undefined)
    throw refusalAbout(
      "no configuration file at ",
      configPath,
      "." + ESTABLISHED_PARTNERSHIP_REMEDY,
    );
  const raw = readConfigDocument(configPath, { whenMissing: "refuse" });
  const connection =
    raw !== null && typeof raw === "object"
      ? (raw as Record<string, unknown>)["connection"]
      : undefined;
  const relayUrls = safeParseConnectionRelayUrls(
    connection !== null &&
      typeof connection === "object" &&
      !Array.isArray(connection) &&
      (connection as Record<string, unknown>)["channel"] === "webrtc"
      ? connection
      : {},
  );
  if (!relayUrls.success)
    throw refusalAbout(
      "config file ",
      configPath,
      ` could not be loaded: ${describeConfigSchemaError({
        issues: relayUrls.error.issues.map((issue) => ({
          ...issue,
          path: ["connection", ...issue.path],
        })),
      })}. Fix it and run the command again.`,
    );
  return source;
}

/**
 * The partnership's configuration at `configPath`, read through the
 * sensitive-file parse and validated against the exchange schema. A shared
 * secret or expiry in it is not read, and `log` is warned of it as a run warns.
 *
 * @throws {UsageError} where no file is there or it does not load.
 */
export function readPartnershipConfig(
  configPath: string,
  log: { warn: (message: string) => void },
): ExchangeSpec {
  if (!fs.existsSync(configPath))
    throw refusalAbout(
      "no configuration file at ",
      configPath,
      "." + ESTABLISHED_PARTNERSHIP_REMEDY,
    );
  let source: string;
  try {
    source = fs.readFileSync(configPath, "utf8");
  } catch (err) {
    throw refusalAbout(
      "config file ",
      configPath,
      ` could not be read${errnoClause(err)}`,
    );
  }
  const parsed = parseSensitiveYaml(
    source,
    messageWithOperatorText`config file ${operatorSuppliedText(configPath)}`,
  );
  const ignored = takeInjectedAuth(parsed);
  try {
    const spec = parseExchangeSpec(parsed);
    warnUnusedAuthentication(ignored, spec.keyStore, log);
    return spec;
  } catch (err) {
    throw refusalAbout(
      "config file ",
      configPath,
      ` could not be loaded: ${describeConfigSchemaError(err)}. Fix it and ` +
        "run the command again.",
    );
  }
}

/** What a store holding no key, and one whose secret expired, state. */
const UNUSABLE_KEY: {
  readonly [K in KeyStoreKind]: {
    missingLead: string;
    missing: string;
    reestablish: string;
  };
} = {
  file: {
    missingLead: "no key file at ",
    missing: "." + ESTABLISHED_PARTNERSHIP_REMEDY,
    reestablish:
      "one party removes its key file and runs 'alcove invite', and the " +
      "other runs 'alcove accept' with the invitation, which replaces its " +
      "key file in place.",
  },
  vault: {
    missingLead: "",
    missing:
      " holds no key to authenticate a terms update. Store the " +
      "partnership's key there, then run the command again.",
    reestablish: `${VAULT_RE_INVITE_CLAUSE}.`,
  },
};

/**
 * `keyFile`, read from `location` in a store of `kind`, where it holds a
 * usable shared secret.
 *
 * @throws {UsageError} where there is no key, or its secret has expired: an
 *   expired secret is one no exchange can use, so the partnership is
 *   re-established rather than updated.
 */
function usablePartnershipKey(
  keyFile: KeyFile | undefined,
  kind: KeyStoreKind,
  location: string,
): KeyFile {
  const unusable = UNUSABLE_KEY[kind];
  if (keyFile === undefined)
    throw refusalAbout(
      unusable.missingLead,
      kind === "file" ? anchoredPath(location) : location,
      unusable.missing,
    );
  if (checkKeyFileExpiry(keyFile, Date.now()) === "expired")
    throw refusalAbout(
      "the shared secret in ",
      location,
      ` expired ${localTimeText(keyFile.expires ?? "(unknown)")}, so it cannot ` +
        "authenticate a terms update. Re-establish the partnership instead: " +
        unusable.reestablish,
    );
  return keyFile;
}

/**
 * The key in `keyStore`, whose shared secret is the one both parties hold and a
 * terms update is authenticated under. A store's own failure to read passes
 * through.
 *
 * @throws {UsageError} where the store holds no key, it is malformed, or its
 *   secret has expired.
 */
export async function readStoredPartnershipKey(
  keyStore: KeyStore,
): Promise<KeyFile> {
  return usablePartnershipKey(
    await keyStore.load(),
    keyStore.kind,
    keyStore.location,
  );
}

/** The name of the file a terms update made at `at` is saved to:
 * `terms-update-` and the UTC time, to the second. */
export function termsUpdateFileName(at: Date): string {
  const compactUtc = at.toISOString().slice(0, 19).replace(/[-:]/g, "");
  return `terms-update-${compactUtc}Z.txt`;
}

/**
 * Save `update` to a new owner-only file named for `at`
 * ({@link termsUpdateFileName}) in the folder holding the configuration at
 * `configPath`, and return its path. The file is created only where nothing
 * is at the name, so a second update made in the same second overwrites
 * nothing.
 *
 * @throws {FileExistsError} where something is already at the name, and the
 *   write's own error where it fails.
 */
export function saveTermsUpdateFile(
  configPath: string,
  update: string,
  at: Date,
): string {
  const filePath = besideFile(
    anchoredPath(configPath),
    termsUpdateFileName(at),
  );
  writeFileOwnerOnly(filePath, `${update}\n`, { exclusive: true });
  return filePath;
}
