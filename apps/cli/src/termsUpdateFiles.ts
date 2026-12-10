/**
 * The two files `alcove update` and `alcove apply` read: the established
 * partnership's configuration and the key file holding the shared secret a
 * terms update is authenticated under. Neither command writes the key file.
 * Also the file `alcove update` saves a made update to.
 */

import fs from "node:fs";
import path from "node:path";

import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  parseExchangeSpec,
  UsageError,
} from "@alcove/core";
import type { ExchangeSpec } from "@alcove/core";

import {
  describeConfigSchemaError,
  loadConfigLinkageSource,
  type ConfigLinkageSource,
} from "./config";
import { writeFileOwnerOnly } from "./fileUtils";
import { checkKeyFileExpiry, loadKeyFile, type KeyFile } from "./keyFile";
import type { KeyStore } from "./keyStore";
import { keyStoreFailureOf, type KeyStoreKind } from "./keyStoreWords";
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
  return keepOperatorSuppliedText(new UsageError(message.text), message);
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
 * them (`loadConfigLinkageSource`).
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
  return source;
}

/**
 * The partnership's configuration at `configPath`, read as `alcove exchange`
 * reads it: through the sensitive-file parse, and validated against the
 * exchange schema.
 *
 * @throws {UsageError} where no file is there or it does not load.
 */
export function readPartnershipConfig(configPath: string): ExchangeSpec {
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
      ` could not be read: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const parsed = parseSensitiveYaml(
    source,
    messageWithOperatorText`config file ${operatorSuppliedText(configPath)}`,
  );
  try {
    return parseExchangeSpec(parsed);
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
      "remove the key file on both sides, then one party runs 'alcove " +
      "invite' and the other 'alcove accept'.",
  },
  vault: {
    missingLead: "",
    missing:
      " holds no key to authenticate a terms update. Store the " +
      "partnership's key there, then run the command again.",
    reestablish:
      "delete the secret, then run 'alcove exchange --invitation " +
      "INVITATION' with a new invitation from your partner.",
  },
};

function malformedKeyRefusal(location: string, err: unknown): UsageError {
  return refusalAbout(
    "key file at ",
    location,
    ` is malformed: ${err instanceof Error ? err.message : String(err)}`,
  );
}

/**
 * The shared secret in `keyFile`, read from `location` in a store of `kind`.
 *
 * @throws {UsageError} where there is no key, or its secret has expired: an
 *   expired secret is one no exchange can use, so the partnership is
 *   re-established rather than updated.
 */
function partnershipSecretIn(
  keyFile: KeyFile | undefined,
  kind: KeyStoreKind,
  location: string,
): string {
  const unusable = UNUSABLE_KEY[kind];
  if (keyFile === undefined)
    throw refusalAbout(unusable.missingLead, location, unusable.missing);
  if (checkKeyFileExpiry(keyFile, Date.now()) === "expired")
    throw refusalAbout(
      "the shared secret in ",
      location,
      ` expired at ${keyFile.expires ?? "(unknown)"}, so it cannot ` +
        "authenticate a terms update. Re-establish the partnership instead: " +
        unusable.reestablish,
    );
  return keyFile.sharedSecret;
}

/**
 * The shared secret in the key file at `keyPath`, the one both parties hold
 * and a terms update is authenticated under.
 *
 * @throws {UsageError} where no key file is there, it is malformed, or its
 *   secret has expired.
 */
export function readPartnershipSecret(keyPath: string): string {
  let keyFile;
  try {
    keyFile = loadKeyFile(keyPath);
  } catch (err) {
    if (err instanceof UsageError) throw err;
    throw malformedKeyRefusal(keyPath, err);
  }
  return partnershipSecretIn(keyFile, "file", keyPath);
}

/**
 * The shared secret in `keyStore`, as {@link readPartnershipSecret} reads it
 * from a key file. A store's own failure to read passes through.
 */
export async function readStoredPartnershipSecret(
  keyStore: KeyStore,
): Promise<string> {
  let keyFile;
  try {
    keyFile = await keyStore.load();
  } catch (err) {
    if (err instanceof UsageError || keyStoreFailureOf(err) !== undefined)
      throw err;
    throw malformedKeyRefusal(keyStore.location, err);
  }
  return partnershipSecretIn(keyFile, keyStore.kind, keyStore.location);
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
  const filePath = path.join(
    path.dirname(path.resolve(configPath)),
    termsUpdateFileName(at),
  );
  writeFileOwnerOnly(filePath, `${update}\n`, { exclusive: true });
  return filePath;
}
