import { isDeepStrictEqual } from "node:util";

import type { Argv, Arguments } from "yargs";

import {
  DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
  DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
  DEFAULT_VAULT_KV_MOUNT,
  safeParseKeyStoreConfig,
  type KeyStoreConfig,
} from "@alcove/core/config/keyStore";
import { UsageError } from "@alcove/errors/errors";
import {
  snakeizeKey,
  snakeizeKeys,
} from "@alcove/document-schema/camelizeKeys";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  configFileArgument,
  wholeCommandArgument,
} from "@alcove/party-files/commandLine";
import { referencesNameOneFile } from "@alcove/party-files/configFilePaths";

import type { KeyStore } from "./keyStore";
import {
  secretContentsFailureOf,
  VAULT_SECRET_FOR_NEW_KEY,
  vaultSecretForNewKeyStep,
} from "./keyStoreWords";
import { singleValue } from "./util/flags";
import { configFileVaultKeyStore, vaultKeyStore } from "./vaultKeyStore";

/** A flag naming one field of the `key_store` block. */
export interface KeyStoreFlag {
  flag: string;
  /** The field's path inside the block, as `alcove.yaml` spells it. */
  keyPath: readonly string[];
  describe: string;
}

/**
 * The flags naming the fields of the `key_store` block
 * (docs/EXCHANGE_REFERENCE.md, key_store). The block they build is validated
 * by core's one schema, `KeyStoreConfigSchema`.
 */
export const KEY_STORE_FLAGS: readonly KeyStoreFlag[] = [
  {
    flag: "vault-address",
    keyPath: ["address"],
    describe:
      "the Vault or OpenBao server, such as https://vault.example.org:8200 " +
      "(key_store.address)",
  },
  {
    flag: "vault-mount",
    keyPath: ["mount"],
    describe:
      "where its KV version 2 engine is mounted; secret when absent " +
      "(key_store.mount)",
  },
  {
    flag: "vault-path",
    keyPath: ["path"],
    describe:
      "the secret's path under that mount, such as alcove/agency-b " +
      "(key_store.path)",
  },
  {
    flag: "vault-role",
    keyPath: ["auth", "role"],
    describe:
      "the Vault role bound to the pod's service account (key_store.auth.role)",
  },
  {
    flag: "vault-auth-mount",
    keyPath: ["auth", "mount"],
    describe:
      "where the Kubernetes auth method is mounted; kubernetes when absent " +
      "(key_store.auth.mount)",
  },
  {
    flag: "vault-service-account-token",
    keyPath: ["auth", "service_account_token"],
    describe:
      "the service account token's file as @path; the pod's own token when " +
      "absent (key_store.auth.service_account_token)",
  },
];

/**
 * The fields a block built from {@link KEY_STORE_FLAGS} states with no flag:
 * the one backend and the one sign-in method the block takes.
 */
export const KEY_STORE_IMPLIED_FIELDS: ReadonlyArray<{
  keyPath: readonly string[];
  value: string;
}> = [
  { keyPath: ["backend"], value: "vault" },
  { keyPath: ["auth", "method"], value: "kubernetes" },
];

/** The `alcove config set` command naming a key store, its values to fill in. */
export const SET_KEY_STORE_COMMAND =
  "alcove config set key_store.backend=vault key_store.address=URL " +
  "key_store.path=PATH key_store.auth.method=kubernetes " +
  "key_store.auth.role=ROLE";

/** The `alcove config set` command that writes `config` into `configPath`, in
 * place of the block the file states where `replaces`. */
function setKeyStoreCommand(
  config: KeyStoreConfig,
  configPath: string,
  replaces: boolean,
): string {
  const settings = [...KEY_STORE_IMPLIED_FIELDS, ...KEY_STORE_FLAGS].flatMap(
    ({ keyPath }) => {
      const value = keyPath.reduce<unknown>(
        (node, key) => (node as Record<string, unknown>)[key],
        snakeizeKeys(config),
      );
      return value === undefined
        ? []
        : [
            ` key_store.${keyPath.join(".")}=${wholeCommandArgument(String(value))}`,
          ];
    },
  );
  return (
    `alcove config set${configFileArgument(configPath)}` +
    (replaces ? " --unset=key_store" : "") +
    settings.join("")
  );
}

/** Add {@link KEY_STORE_FLAGS} to `cmd`, each description after `lead`. */
export function addKeyStoreOptions(cmd: Argv, lead: string): Argv {
  return KEY_STORE_FLAGS.reduce(
    (built, { flag, describe }) =>
      built.option(flag, { type: "string", describe: `${lead}: ${describe}` }),
    cmd,
  );
}

/** The {@link KEY_STORE_FLAGS} given on the command line, each read once. */
export function givenKeyStoreFlags(
  argv: Arguments,
): Array<{ flag: KeyStoreFlag; value: string }> {
  return KEY_STORE_FLAGS.flatMap((flag) => {
    const value = singleValue(argv, flag.flag);
    return value === undefined ? [] : [{ flag, value: String(value) }];
  });
}

function setAt(
  block: Record<string, unknown>,
  keyPath: readonly string[],
  value: string,
): void {
  let node = block;
  for (const segment of keyPath.slice(0, -1)) {
    node[segment] ??= {};
    node = node[segment] as Record<string, unknown>;
  }
  node[keyPath[keyPath.length - 1]] = value;
}

/**
 * The `key_store` block {@link KEY_STORE_FLAGS} name, validated by core's
 * schema, or `undefined` where none of them is given.
 *
 * @throws {UsageError} naming the flag of each field the schema refuses.
 */
export function keyStoreFromFlags(argv: Arguments): KeyStoreConfig | undefined {
  const given = givenKeyStoreFlags(argv);
  if (given.length === 0) return undefined;
  const raw: Record<string, unknown> = {};
  for (const { keyPath, value } of KEY_STORE_IMPLIED_FIELDS)
    setAt(raw, keyPath, value);
  for (const { flag, value } of given) setAt(raw, flag.keyPath, value);
  const parsed = safeParseKeyStoreConfig(raw);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((issue) => {
    const path = issue.path.map((segment) => snakeizeKey(String(segment)));
    const flag = KEY_STORE_FLAGS.find(
      ({ keyPath }) => keyPath.join(".") === path.join("."),
    );
    if (flag === undefined) return issue.message;
    return given.some((entry) => entry.flag === flag)
      ? `--${flag.flag}: ${issue.message}`
      : `--${flag.flag} is required`;
  });
  throw new UsageError(
    `the Vault flags do not name a key store: ${problems.join("; ")}. ` +
      "Give or correct each flag named, then run the command again.",
  );
}

/** `spec` with the `key_store` block a new configuration is written with. */
export function withKeyStoreConfig<T extends { keyStore?: KeyStoreConfig }>(
  spec: T,
  keyStoreConfig: KeyStoreConfig | undefined,
): T {
  return keyStoreConfig === undefined
    ? spec
    : { ...spec, keyStore: keyStoreConfig };
}

/** `config` with the defaults its absent mount and token fields stand for. */
function withKeyStoreDefaults(config: KeyStoreConfig): KeyStoreConfig {
  return {
    ...config,
    mount: config.mount ?? DEFAULT_VAULT_KV_MOUNT,
    auth: {
      ...config.auth,
      mount: config.auth.mount ?? DEFAULT_VAULT_KUBERNETES_AUTH_MOUNT,
      serviceAccountToken:
        config.auth.serviceAccountToken ??
        DEFAULT_SERVICE_ACCOUNT_TOKEN_REFERENCE,
    },
  };
}

/** `config` without its service account token reference. */
function withoutToken(config: KeyStoreConfig): KeyStoreConfig {
  return {
    ...config,
    auth: { ...config.auth, serviceAccountToken: undefined },
  };
}

/**
 * Refuse a key store the Vault flags name beside a configuration the command
 * keeps rather than writes, where that configuration's own `key_store`
 * differs: the command stores the key where the kept configuration says. The
 * service account token compares by the file each names: the flag's against
 * the working directory, the kept configuration's against its folder.
 *
 * @throws {UsageError} for one that differs.
 */
export function refuseKeyStoreFlagsBesideKeptConfig(
  flagged: KeyStoreConfig | undefined,
  kept: KeyStoreConfig | undefined,
  configPath: string,
): void {
  if (flagged === undefined) return;
  if (kept !== undefined) {
    const flaggedBlock = withKeyStoreDefaults(flagged);
    const keptBlock = withKeyStoreDefaults(kept);
    if (
      isDeepStrictEqual(withoutToken(flaggedBlock), withoutToken(keptBlock)) &&
      referencesNameOneFile(
        keptBlock.auth.serviceAccountToken,
        configPath,
        flaggedBlock.auth.serviceAccountToken ?? "",
      )
    )
      return;
  }
  const message = messageWithOperatorText`the configuration at ${operatorSuppliedText(
    configPath,
  )} already exists and ${kept === undefined ? "names no key store" : "names another key store"}, so the Vault flags were refused and nothing was written. Set its key store with the command below, or name a new configuration with --config-file.`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [setKeyStoreCommand(flagged, configPath, kept !== undefined)],
  );
}

/** A configuration a command keeps, whose `key_store` it saves its key in. */
export interface KeptKeyStoreConfiguration {
  configFile: string;
  /** Whether the command was also given the Vault flags. */
  vaultFlagsGiven: boolean;
}

/**
 * The step for a secret already holding a key, readable or not, or, where
 * `holdsOther`, something else. With no `kept` configuration naming the
 * secret, what it holds may be in use elsewhere, so the delete is offered on
 * a condition.
 */
function heldKeyStep(
  kept: KeptKeyStoreConfiguration | undefined,
  holdsOther = false,
): MessageWithOperatorText {
  if (kept === undefined)
    return messageWithOperatorText`Change --vault-path to ${VAULT_SECRET_FOR_NEW_KEY}, or, if ${
      holdsOther
        ? "nothing else uses this secret"
        : "no other exchange uses the key this secret holds"
    }, have this secret's current version deleted in Vault. Then run the command again.`;
  const flagsStep = kept.vaultFlagsGiven
    ? " If you change key_store.path, leave out the Vault flags, or change " +
      "--vault-path to match."
    : "";
  return messageWithOperatorText`To start this exchange over with a new invitation, ${vaultSecretForNewKeyStep(
    kept.configFile,
  )}, then run the command again.${flagsStep}`;
}

/**
 * The Vault secret `config` names, signed in to and read, for a command
 * writing an exchange's first key there: a store the Vault flags name, or
 * the one the `kept` configuration names.
 *
 * @throws {UsageError} where the secret already holds a key, or anything else a
 *   run cannot read as one, writing nothing.
 */
export async function openEmptyKeyStore(
  config: KeyStoreConfig,
  kept?: KeptKeyStoreConfiguration,
): Promise<KeyStore> {
  const store =
    kept === undefined
      ? vaultKeyStore(config)
      : configFileVaultKeyStore(config, kept.configFile);
  try {
    await store.open();
  } catch (err) {
    const failure = secretContentsFailureOf(err);
    if (failure === undefined) throw err;
    const message = messageWithOperatorText`${failure.happened}, so nothing was written. ${heldKeyStep(
      kept,
      failure.cause === "stored-contents",
    )}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (store.startingContents() === undefined) return store;
  const message = messageWithOperatorText`${operatorSuppliedText(
    store.location,
  )} already holds a key, so nothing was written. ${heldKeyStep(kept)}`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}
