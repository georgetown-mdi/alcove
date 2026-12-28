import fs from "node:fs";

import type { Argv, Arguments } from "yargs";

import { anchoredPath } from "@alcove/cli-contract/config-paths";
import { serializeKeyFile } from "@alcove/core/config/keyFile";
import { markStatesItsOwnNextStep, UsageError } from "@alcove/errors/errors";
import { bytesEqual } from "@alcove/crypto-primitives/crypto";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { readConfigDocument } from "@alcove/party-files/configDocument";
import { configFileRefusal } from "@alcove/party-files/configInPlaceEdit";
import { warnIfHardLinked } from "@alcove/party-files/fileUtils";
import { systemRealPath } from "@alcove/party-files/realPath";

import { DEFAULT_CONFIG_PATH } from "../config";
import { loadConfigKeyStore } from "../config/loaders";
import { KEY_MOVE_DOC_URL } from "../docLinks";
import {
  DEFAULT_KEY_FILE_HELP,
  keyFileUnusableCauseOf,
  loadKeyFile,
  type KeyFile,
} from "../keyFile";
import { KeyStoreWriteConflictError } from "../keyStore";
import { SET_KEY_STORE_COMMAND } from "../keyStoreOptions";
import {
  keyStoreFailureOf,
  locationBesideFailure,
  vaultSecretForNewKeyStep,
  vaultStep,
  type KeyStoreFailureCause,
} from "../keyStoreWords";
import {
  addLoggingOptions,
  configFileFlag,
  keyFileFlag,
} from "../optionDefinitions";
import { runOrExit } from "../util/exit";
import { singleValue } from "../util/flags";
import { configureLogging, logLevelFlag } from "../util/logging";
import { configFileVaultKeyStore } from "../vaultKeyStore";

/**
 * Whether `a` and `b` are the same key file contents, their serialized bytes
 * compared in constant time over the longer one's length.
 */
function sameKeyContents(a: KeyFile, b: KeyFile): boolean {
  const bytes = (keyFile: KeyFile) =>
    new TextEncoder().encode(serializeKeyFile(keyFile));
  return bytesEqual(bytes(a), bytes(b));
}

/**
 * A failure of the move, naming the key file it left in place: what
 * happened, then `step`. Raised as `make`, so its exit code is the cause's.
 */
function leftInPlace(
  make: new (message: string) => Error,
  happened: string,
  keyFilePath: string,
  step: string | MessageWithOperatorText,
): Error {
  const message = messageWithOperatorText`${happened}, and the key file at ${operatorSuppliedText(
    keyFilePath,
  )} was left in place. ${step}`;
  return keepOperatorSuppliedText(new make(message.text), message);
}

/**
 * The step for a store failure of `cause` during the move. The key file at
 * `keyFilePath` holds the current key, so it replaces what the secret holds
 * and a run cannot use; once it has, the command finds the two the same and
 * finishes. A newer version can compare a key it wrote with the key file, and
 * this one cannot.
 */
function moveStep(
  cause: KeyStoreFailureCause,
  keyFilePath: string,
): string | MessageWithOperatorText {
  switch (cause) {
    case "stored-key-newer":
      return (
        "Run this command again with the newer version of Alcove that wrote " +
        "the key in the secret."
      );
    case "stored-contents":
    case "stored-key-unreadable":
      return messageWithOperatorText`Store the key file's contents in the secret's key_file field, as key_file=@${operatorSuppliedText(
        keyFilePath,
      )}, then run this command again.`;
    default:
      return `${vaultStep(cause)}, then run this command again.`;
  }
}

/** {@link leftInPlace} for a failed write or read of the store. */
function storeFailure(
  err: unknown,
  keyFilePath: string,
  location: string,
): Error {
  if (!(err instanceof Error)) return new Error(String(err));
  const failure = keyStoreFailureOf(err);
  const cause = failure?.happened ?? err.message.replace(/\.$/, "");
  const happened = cause.includes(location)
    ? cause
    : `${cause}, while moving the key into ${locationBesideFailure(cause, location)}`;
  const step =
    failure === undefined
      ? "Fix that, then run this command again."
      : moveStep(failure.cause, keyFilePath);
  return leftInPlace(
    err instanceof UsageError ? UsageError : Error,
    happened,
    keyFilePath,
    step,
  );
}

/**
 * Run `step`, which acts on the key file at `path`: a failure names `path`
 * and the secret's `location`, where the key now is.
 */
function attemptOnKeyFile<T>(path: string, location: string, step: () => T): T {
  try {
    return step();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const message = messageWithOperatorText`the key is stored in ${operatorSuppliedText(
      location,
    )}, but the key file at ${operatorSuppliedText(path)} could not be removed${
      code === undefined ? "" : ` (${code})`
    }. Remove the key file yourself.`;
    throw keepOperatorSuppliedText(new Error(message.text), message);
  }
}

/** {@link leftInPlace} for a key file that is not the one this command copied. */
function keyFileChanged(keyFilePath: string, location: string): Error {
  return leftInPlace(
    Error,
    `the key file changed while this command copied it to ${location}`,
    keyFilePath,
    "Make sure no exchange runs with this key file, delete the secret's " +
      "current version in Vault, then run this command again.",
  );
}

/**
 * {@link leftInPlace} for a key file a newer Alcove rewrote after this command
 * read it. This version cannot tell which copy holds the current key, and that
 * one compares the two.
 */
function keyFileRewrittenByNewer(keyFilePath: string, location: string): Error {
  return leftInPlace(
    UsageError,
    `a newer version of Alcove changed the key file while this command copied it to ${location}`,
    keyFilePath,
    "The key in Vault may be out of date. Run this command again with that " +
      "newer version, and until it succeeds, make sure no exchange runs with " +
      "this configuration or this key file.",
  );
}

/**
 * The failure where the key file is gone or could not be read once its key was
 * stored (`cause`, where a read says why): the store's copy was read back, and
 * nothing shows another good one, so it is kept.
 */
function keyFileUnread(
  keyFilePath: string,
  location: string,
  cause?: unknown,
): Error {
  const message = messageWithOperatorText`the key is stored in ${operatorSuppliedText(
    location,
  )}, but the key file at ${operatorSuppliedText(
    keyFilePath,
  )} could not be read again, so this command did not remove it. Do not delete the key in Vault: it may be the only good copy. Once an exchange with this configuration has completed, remove the key file if it is still there.`;
  return markStatesItsOwnNextStep(
    keepOperatorSuppliedText(
      new UsageError(message.text, cause === undefined ? undefined : { cause }),
      message,
    ),
  );
}

/**
 * The file the key file at `keyFilePath` is: the file a link names, resolved
 * once, where `keyFilePath` is a link, and `keyFilePath` itself otherwise. A
 * link that cannot be resolved is a key file that cannot be read, and nothing
 * is removed.
 */
function resolveKeyFile(keyFilePath: string, location: string): string {
  let isLink: boolean;
  try {
    isLink = fs.lstatSync(keyFilePath).isSymbolicLink();
  } catch {
    return keyFilePath;
  }
  if (!isLink) return keyFilePath;
  try {
    return systemRealPath(keyFilePath);
  } catch (err) {
    throw keyFileUnread(keyFilePath, location, err);
  }
}

/**
 * Remove the key file `target` that `keyFilePath` resolved to, and then
 * `keyFilePath` where it is a link to it. Each failure names the path that
 * could not be removed.
 */
function removeKeyFile(
  keyFilePath: string,
  target: string,
  location: string,
): void {
  attemptOnKeyFile(target, location, () => fs.rmSync(target));
  if (target !== keyFilePath)
    attemptOnKeyFile(keyFilePath, location, () => fs.rmSync(keyFilePath));
}

/**
 * Copy the key file into the store the configuration's `key_store` names
 * and remove it: an exclusive (check-and-set) write, a read back compared in
 * constant time, and a second read of the key file, so a key file a run
 * rewrote meanwhile is kept. Every failure before the removal leaves the key
 * file in place. Where the key file is a link, it is resolved once, before
 * the second read, and the file it named then is read, checked for another
 * hard link, and removed, and then the link. Where that file has another hard
 * link, `log` warns that the other name still holds the key. No message
 * repeats any part of the key.
 *
 * @returns where the key was stored, whether another name still holds it, and
 * whether the key file was a link.
 */
export async function moveKeyFileToStore(
  configPath: string,
  keyFilePath: string,
  log: { warn: (message: string) => void },
): Promise<{ location: string; otherNameRemains: boolean; wasLink: boolean }> {
  readConfigDocument(configPath, { whenMissing: "refuse" });
  const keyStoreConfig = loadConfigKeyStore(configPath);
  if (keyStoreConfig === undefined)
    throw configFileRefusal(
      configPath,
      "names no key store, so there is nowhere to move the key file. Set " +
        `one with '${SET_KEY_STORE_COMMAND}', then run this command again.`,
    );
  const keyFile = loadKeyFile(keyFilePath);
  if (keyFile === undefined) {
    const message = messageWithOperatorText`no key file is at ${operatorSuppliedText(
      anchoredPath(keyFilePath),
    )}, so nothing was moved. Name the key file with --key-file.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const store = configFileVaultKeyStore(keyStoreConfig, configPath);
  try {
    await store.open();
  } catch (err) {
    throw storeFailure(err, keyFilePath, store.location);
  }
  const held = store.startingContents();
  if (held !== undefined && !sameKeyContents(held, keyFile))
    throw leftInPlace(
      UsageError,
      `${store.location} already holds another key, so nothing was written`,
      keyFilePath,
      messageWithOperatorText`To move the key, ${vaultSecretForNewKeyStep(
        configPath,
      )}, then run this command again.`,
    );
  if (held === undefined)
    try {
      await store.save(keyFile, { exclusive: true });
    } catch (err) {
      if (err instanceof KeyStoreWriteConflictError)
        throw leftInPlace(
          UsageError,
          `a key was stored in ${store.location} after this command read ` +
            "it, so nothing was written",
          keyFilePath,
          "Make sure no exchange or other command is writing that secret, " +
            "then run this command again.",
        );
      throw storeFailure(err, keyFilePath, store.location);
    }
  let readBack: KeyFile | undefined;
  try {
    readBack = await store.load();
  } catch (err) {
    throw storeFailure(err, keyFilePath, store.location);
  }
  if (readBack === undefined || !sameKeyContents(readBack, keyFile))
    throw leftInPlace(
      Error,
      `${store.location} did not hold the key file's contents when read ` +
        "back after the write",
      keyFilePath,
      "Make sure no exchange or other command is writing that secret, " +
        "then run this command again.",
    );
  const target = resolveKeyFile(keyFilePath, store.location);
  let current: KeyFile | undefined;
  try {
    current = loadKeyFile(target, { warnOnPermissive: false });
  } catch (err) {
    const cause = keyFileUnusableCauseOf(err);
    if (cause === undefined) throw err;
    if (cause.problem === "newer")
      throw keyFileRewrittenByNewer(keyFilePath, store.location);
    throw keyFileUnread(keyFilePath, store.location, err);
  }
  if (current === undefined) throw keyFileUnread(keyFilePath, store.location);
  if (!sameKeyContents(current, keyFile))
    throw keyFileChanged(keyFilePath, store.location);
  const otherNameRemains = warnIfHardLinked(
    target,
    "key file",
    "shared secret",
    log,
    "remove",
  );
  removeKeyFile(keyFilePath, target, store.location);
  return {
    location: store.location,
    otherNameRemains,
    wasLink: target !== keyFilePath,
  };
}

export function builder(cmd: Argv): Argv {
  return addLoggingOptions(
    cmd
      .usage(
        "Usage: $0 config move-key [--config-file FILE] [--key-file FILE]\n\n" +
          "Move the key file into the Vault secret the configuration's\n" +
          "key_store names: write it there, read it back, and only then\n" +
          "remove the key file. Any failure leaves the key file in place.\n" +
          "Name the secret first with:\n\n" +
          `  ${SET_KEY_STORE_COMMAND}`,
      )
      .epilog(`See ${KEY_MOVE_DOC_URL}`)
      .option("config-file", {
        type: "string",
        describe:
          "the configuration whose key_store names the secret (default: " +
          `${DEFAULT_CONFIG_PATH})`,
      })
      .option("key-file", {
        type: "string",
        describe: `the key file to move (default: ${DEFAULT_KEY_FILE_HELP})`,
      }),
  );
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("config-move-key", async () => {
      const { log, close } = configureLogging({
        logLevel: logLevelFlag(argv),
        logFile: singleValue(argv, "log-file") as string | undefined,
        name: "config-move-key",
      });
      closeLogging = close;
      const configPath = configFileFlag(argv);
      const keyFilePath = keyFileFlag(argv);
      const { location, otherNameRemains, wasLink } = await moveKeyFileToStore(
        configPath,
        keyFilePath,
        log,
      );
      const shown = (text: string): string =>
        redactAndRenderOperatorSuppliedText(operatorSuppliedText(text));
      const removed = wasLink
        ? otherNameRemains
          ? "and removed the link and the file it names, but another name of " +
            "that file still holds the shared secret. "
          : "and removed the link and the file it names. "
        : otherNameRemains
          ? "and removed that name, but another name of the file still holds " +
            "the shared secret. "
          : "and removed the file. ";
      log.info(
        `Moved the key file at ${shown(keyFilePath)} into ${shown(location)} ` +
          removed +
          "Runs with this configuration read and write the shared secret there.",
      );
    });
  } finally {
    closeLogging?.();
  }
}
