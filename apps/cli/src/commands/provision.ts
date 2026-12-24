import fs from "node:fs";
import { anchoredPath, namesSameFile } from "@alcove/cli-contract/config-paths";
import { UsageError } from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  detectFileConflicts,
  FileExistsError,
} from "@alcove/party-files/fileUtils";

import { ConfigWriteError, DEFAULT_CONFIG_PATH, saveConfig } from "../config";
import {
  configLeftWithoutKeyOf,
  markConfigLeftWithoutKey,
} from "../failureRemedy";
import { defaultKeyFileFor, saveKeyFile, type KeyFile } from "../keyFile";
import { KeyStoreWriteConflictError, type KeyStore } from "../keyStore";
import {
  keyStoreFailureOf,
  locationBesideFailure,
  markKeyStoreFailure,
  vaultStep,
} from "../keyStoreWords";
import type { SavedConfigWarningOptions } from "../literalCredentials";
import { exitCodeForError } from "../util/exit";

/**
 * Target paths for {@link provisionConfigAndKey}. Each defaults to the path the
 * `exchange` command reads from, so a provisioned pair is found without explicit
 * flags.
 */
export interface ProvisionTargets {
  /** Where to write `alcove.yaml`; defaults to {@link DEFAULT_CONFIG_PATH}. */
  configPath?: string;
  /** Where to write `.alcove.key`; defaults to {@link defaultKeyFileFor} the configuration path. */
  keyPath?: string;
}

function resolveTargets(targets: ProvisionTargets): {
  configPath: string;
  keyPath: string;
} {
  const configPath = targets.configPath ?? DEFAULT_CONFIG_PATH;
  return {
    configPath,
    keyPath: targets.keyPath ?? defaultKeyFileFor(configPath),
  };
}

/**
 * Which target paths the conflict gate checks for a pre-existing file. The
 * accept path checks only `"key"` (it reconciles a pre-existing config rather
 * than aborting); the online invite path checks both. The same-path guard
 * always runs, regardless of which targets are checked.
 */
export type ConflictTarget = "config" | "key";

/**
 * Which command's refusal of an existing file {@link assertNoProvisionConflicts}
 * writes, so it names the command that uses or replaces what is there. The
 * quick exchange's step needs the configuration and the key file both. The
 * online invite's step needs the configuration, and adds the key file's removal
 * where one exists.
 */
export type ConflictRoute = "quick-exchange-save" | "online-invite";

const OFFLINE_INVITE_STEP =
  ". To make a new invitation from the existing configuration, run " +
  "'alcove invite' without a URL";

function conflictRouteStep(
  route: ConflictRoute | undefined,
  existing: { readonly config: boolean; readonly key: boolean },
): string {
  if (route === "quick-exchange-save" && existing.config && existing.key)
    return ". To run the exchange the existing files set up, run 'alcove exchange'";
  if (route === "online-invite" && existing.config)
    return existing.key
      ? `${OFFLINE_INVITE_STEP}, after removing its key file`
      : OFFLINE_INVITE_STEP;
  return "";
}

function throwIfConflicts(
  configPath: string,
  keyPath: string,
  check: ConflictTarget[] = ["config", "key"],
  route?: ConflictRoute,
): void {
  // Config and key paths must differ, or saveKeyFile's write would silently
  // overwrite saveConfig's. Compared by the file, so `./x` and `x`, or two
  // spellings through a link, are one. Always runs, even when only one target
  // is checked: a narrowed caller still writes both files.
  if (namesSameFile(configPath, keyPath)) {
    const message = messageWithOperatorText`config file and key file must be different paths; both resolve to ${operatorSuppliedText(
      anchoredPath(configPath),
    )}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  const paths: string[] = [];
  if (check.includes("config")) paths.push(configPath);
  if (check.includes("key")) paths.push(keyPath);
  const conflicts = detectFileConflicts(paths);
  if (conflicts.length > 0)
    throw conflictError(
      conflicts,
      conflictRouteStep(route, {
        config: conflicts.includes(configPath),
        key: conflicts.includes(keyPath),
      }),
    );
}

function conflictError(conflicts: string[], step = ""): UsageError {
  const noun = conflicts.length === 1 ? "file" : "files";
  const named = conflicts
    .slice(1)
    .reduce(
      (listed, conflict) =>
        messageWithOperatorText`${listed}, ${operatorSuppliedText(conflict)}`,
      messageWithOperatorText`${operatorSuppliedText(conflicts[0]!)}`,
    );
  const message = messageWithOperatorText`refusing to overwrite existing ${noun}: ${named}; move or remove it, or pass --config-file / --key-file to write elsewhere${step}`;
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * Run `write`, a create-if-absent write of `target`, reporting a file that
 * appeared at `target` after the conflict gate as that gate's own refusal.
 */
function createIfAbsent(target: string, write: () => void): void {
  try {
    write();
  } catch (err) {
    if (err instanceof FileExistsError) throw conflictError([target]);
    throw err;
  }
}

/**
 * Throw a {@link UsageError} if a config or key file already exists at a
 * target path, naming the conflicting path(s). Writes nothing, so a command
 * can call this before any network activity to abort a bootstrap that would
 * otherwise clobber an existing configuration.
 *
 * A check, not a lock: it reports a pre-existing file early, and the
 * create-if-absent writes of {@link provisionConfigAndKey} refuse one created
 * after it.
 */
export function assertNoProvisionConflicts(
  targets: ProvisionTargets = {},
  check: ConflictTarget[] = ["config", "key"],
  route?: ConflictRoute,
): void {
  const { configPath, keyPath } = resolveTargets(targets);
  throwIfConflicts(configPath, keyPath, check, route);
}

/**
 * The configuration side of {@link provisionConfigAndKey}.
 *
 * - `write`: write a fresh config from this spec, gating both target paths.
 * - `reuse`: keep the pre-existing config file at the target path instead of
 *   writing one. The caller has already reconciled it against the invitation
 *   (and, online, the URL) and confirmed it agrees, so only the key file is
 *   written. The key path is still gated -- a pre-existing key remains a hard
 *   conflict -- while the config write and its failure rollback are skipped,
 *   so the user's config is never replaced. The function is the caller's
 *   in-place record writes to the kept config, run after the gate and before
 *   the key is written. The key is the last write, so a record write that
 *   fails (a read-only configuration directory) leaves no key behind and the
 *   same command can be run again.
 */
export type ProvisionedConfig =
  { write: ExchangeSpec } | { reuse: (configPath: string) => void };

/** Options for {@link provisionConfigAndKey}. */
export interface ProvisionOptions {
  /**
   * Where the warnings about a written config go: one holding a credential as
   * typed, a local path saved whose file is outside the config's folder, and
   * a local path that leaves the folder and comes back in by its name. They
   * are given only once the key is written, since a key-write failure removes
   * the config.
   */
  savedConfigWarning?: SavedConfigWarningOptions;
}

/**
 * Whether `error`, or any link in its `cause` chain, is a
 * {@link provisionConfigAndKey} failure whose already-written config is still on
 * disk because the rollback of that write also failed. A caller reporting what
 * did and did not persist reads this rather than probing the config path, where
 * a file is equally likely to be one this call never wrote.
 */
export function provisionLeftConfigOnDisk(error: unknown): boolean {
  return configLeftWithoutKeyOf(error) !== undefined;
}

/** What {@link provisionConfigAndKey} states behind a reused config's path. */
const REUSED_CONFIG_REMOVED_REMEDY =
  " no longer exists; it was reconciled for reuse but has since been " +
  "removed. Re-run the command so a fresh configuration is written, or " +
  "restore the file.";

/**
 * Refuse, with nothing written, a reused config that was removed since the
 * caller reconciled it, rather than write a key that would be orphaned.
 */
export function assertReusedConfigPresent(configPath: string): void {
  if (detectFileConflicts([configPath]).length > 0) return;
  const message = messageWithOperatorText`the configuration file at ${operatorSuppliedText(
    configPath,
  )}${REUSED_CONFIG_REMOVED_REMEDY}`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * Provision a config and key pair, refusing to clobber existing files.
 * Re-runs the conflict gate (safe to call even if the caller skipped
 * {@link assertNoProvisionConflicts}) and writes nothing if a gated target
 * exists. Each file is then written create-if-absent, so one that appears
 * after the gate is refused the same way rather than replaced.
 * `keyData.expires` is written when set and omitted otherwise.
 *
 * With `config.reuse` (see {@link ProvisionedConfig}), the config write is
 * skipped and only the key is written and gated. Before writing the key, the
 * config's presence is re-checked: if it was removed since the caller
 * reconciled it, this throws rather than orphaning a key with no matching
 * config. `config.reuse` then runs, and the key is written only once it
 * returns.
 *
 * Both writers link a temp file onto the target, which refuses an existing
 * one (see docs/spec/CREDENTIAL_STORAGE.md#posix-write-discipline), and
 * clean up their own temp file on failure. The config is written first, so a
 * key-write failure leaves it behind; this removes it before the error
 * propagates, except when reusing an existing config, which is the user's
 * file. A failed removal leaves the config on disk and marks the propagating
 * error ({@link provisionLeftConfigOnDisk}). The key path itself is never
 * deleted on failure, since saveKeyFile writes nothing there to remove. Parent
 * directories created for a nested target path are left in place.
 *
 * @returns the resolved paths (the key always written; the config only when
 *   not reusing an existing one).
 */
export function provisionConfigAndKey(
  config: ProvisionedConfig,
  keyData: KeyFile,
  targets: ProvisionTargets = {},
  options: ProvisionOptions = {},
): { configPath: string; keyPath: string } {
  const resolved = resolveTargets(targets);
  const reusesConfig = "reuse" in config;
  // Reusing an existing config gates only the key path; the config is
  // expected to be present. The same-path guard inside throwIfConflicts still
  // runs.
  throwIfConflicts(
    resolved.configPath,
    resolved.keyPath,
    reusesConfig ? ["key"] : ["config", "key"],
  );
  const heldWarnings: string[] = [];
  // Outside the try: a saveConfig failure is atomic (nothing written), so it
  // propagates before the key is touched.
  if ("reuse" in config) {
    // Re-check the config's presence right before writing the key: if it was
    // removed since the caller reconciled it (the TOCTOU window between
    // reconcile and here), writing the key would orphan it. Nothing has been
    // written yet, so aborting here leaves no residue. Mirrors the online
    // hook's pre-write re-gate; the same-path guard already ran in
    // throwIfConflicts above.
    assertReusedConfigPresent(resolved.configPath);
    config.reuse(resolved.configPath);
  } else {
    createIfAbsent(resolved.configPath, () =>
      saveConfig(resolved.configPath, config.write, {
        exclusive: true,
        log: { warn: (message) => heldWarnings.push(message) },
      }),
    );
  }
  try {
    createIfAbsent(resolved.keyPath, () =>
      saveKeyFile(resolved.keyPath, keyData, { exclusive: true }),
    );
  } catch (err) {
    // Roll back only a config THIS call wrote; the key write left nothing, and a
    // reused config is the user's pre-existing file and must never be deleted.
    if (!reusesConfig) {
      try {
        fs.rmSync(resolved.configPath, { force: true });
      } catch {
        // Best-effort rollback; the key-write error below is still the one
        // reported. Record the outcome on it: a caller that reported the
        // config as unsaved would misstate what the operator has to clean up
        // before re-provisioning.
        if (typeof err === "object" && err !== null)
          markConfigLeftWithoutKey(err, resolved.configPath);
      }
    }
    throw err;
  }
  const log = options.savedConfigWarning?.log ?? getLogger("config");
  for (const warning of heldWarnings) log.warn(warning);
  return resolved;
}

/**
 * `err`, a Vault failure that does not name the secret being written, raised
 * again with the secret's `location` after what happened and the same step,
 * its class (so its exit code) and cause kept; any other error as it is.
 */
export function namingSecret(err: unknown, location: string): unknown {
  const failure = keyStoreFailureOf(err);
  if (
    failure === undefined ||
    !(err instanceof Error) ||
    failure.happened.includes(location)
  )
    return err;
  const message = messageWithOperatorText`${failure.happened}, while saving the key in ${operatorSuppliedText(
    locationBesideFailure(failure.happened, location),
  )}. ${vaultStep(failure.cause)}.`;
  const make = err instanceof UsageError ? UsageError : Error;
  return markKeyStoreFailure(
    keepOperatorSuppliedText(new make(message.text), message),
    failure.cause,
    failure.happened,
  );
}

/**
 * {@link provisionConfigAndKey} for a key kept in `store`, the opened, empty
 * store the configuration's `key_store` names: no key file is written. A
 * fresh configuration is written first and removed again where the key's
 * exclusive write fails; a reused one runs `config.reuse` before that write.
 * A local fault writing the configuration is reported as
 * {@link refuseLocalWriteFault} reports it for `command`.
 *
 * @returns the configuration's path.
 */
export async function provisionConfigAndStoredKey(
  command: OfflineProvisioningCommand,
  config: ProvisionedConfig,
  keyData: KeyFile,
  store: KeyStore,
  configPath: string,
): Promise<string> {
  const heldWarnings: string[] = [];
  refuseLocalWriteFault(
    command,
    {
      what: "the configuration",
      ...(!("reuse" in config) && { pathFlags: "--config-file" }),
    },
    () => {
      if ("reuse" in config) {
        assertReusedConfigPresent(configPath);
        config.reuse(configPath);
        return;
      }
      if (detectFileConflicts([configPath]).length > 0)
        throw conflictError([configPath]);
      createIfAbsent(configPath, () =>
        saveConfig(configPath, config.write, {
          exclusive: true,
          log: { warn: (message) => heldWarnings.push(message) },
        }),
      );
    },
  );
  try {
    await store.save(keyData, { exclusive: true });
  } catch (saveError) {
    const err = namingSecret(saveError, store.location);
    let configLeft = false;
    if (!("reuse" in config))
      try {
        fs.rmSync(configPath, { force: true });
      } catch {
        configLeft = true;
        if (typeof err === "object" && err !== null)
          markConfigLeftWithoutKey(err, configPath);
      }
    if (!(err instanceof KeyStoreWriteConflictError)) throw err;
    // A reused configuration was run through `config.reuse` first, which may
    // have edited it.
    const keyUnsaved = configLeft || "reuse" in config;
    const message = messageWithOperatorText`${operatorSuppliedText(
      store.location,
    )} already holds a key, stored after this command read it, so ${keyUnsaved ? "the key was not saved" : "nothing was written"}. Make sure no other command is writing that secret, then run this command again.`;
    const refusal = keepOperatorSuppliedText(
      new UsageError(message.text),
      message,
    );
    throw configLeft ? markConfigLeftWithoutKey(refusal, configPath) : refusal;
  }
  const log = getLogger("config");
  for (const warning of heldWarnings) log.warn(warning);
  return configPath;
}

/**
 * The command a {@link refuseLocalWriteFault} failure names: what the files
 * were being written for, and the step to repeat once the path is fixed.
 */
export interface OfflineProvisioningCommand {
  /** The object of the write, e.g. `"this acceptance"`. */
  writingFor: string;
  /** The step to repeat, e.g. `"accept the invitation again"`. */
  rerun: string;
  /** What the failure adds after that step, e.g. what the repeat redoes. */
  afterRerun?: string;
}

/**
 * Run `write`, a write to this machine's filesystem alone, reporting a fault
 * the filesystem raised -- a permission or I/O fault -- as a
 * {@link UsageError} (exit 64) rather than the unavailable (69) the command
 * boundary gives an error it does not classify. An error the boundary does
 * classify keeps its own code, except a configuration file that could not be
 * rewritten ({@link ConfigWriteError}), whose fault is quoted here in place of
 * its own remedy. `written` names what was being written, and
 * `pathFlags`, where given, the flags that name another path for it.
 */
export function refuseLocalWriteFault<T>(
  command: OfflineProvisioningCommand,
  written: { what: string | MessageWithOperatorText; pathFlags?: string },
  write: () => T,
): T {
  try {
    return write();
  } catch (err) {
    // Every write here is local, so nothing that fails it is a transport.
    const configWrite = err instanceof ConfigWriteError;
    if (!configWrite && exitCodeForError(err) !== 69) throw err;
    const otherFlagsClause =
      written.pathFlags !== undefined
        ? `, or name another path with ${written.pathFlags}`
        : "";
    const fault = configWrite
      ? err.fault
      : err instanceof Error
        ? err.message
        : String(err);
    const message = messageWithOperatorText`could not write ${written.what} for ${command.writingFor}: ${fault}. Fix the permissions or the fault on that path${otherFlagsClause}, then ${command.rerun}.${
      command.afterRerun === undefined ? "" : ` ${command.afterRerun}`
    }`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
}

/**
 * {@link provisionConfigAndKey} for an offline invite or acceptance, through
 * {@link refuseLocalWriteFault}.
 */
export function provisionOfflineCommandFiles(
  command: OfflineProvisioningCommand,
  ...args: Parameters<typeof provisionConfigAndKey>
): ReturnType<typeof provisionConfigAndKey> {
  return refuseLocalWriteFault(
    command,
    {
      what: "the configuration and key file",
      pathFlags: "--config-file or --key-file",
    },
    () => provisionConfigAndKey(...args),
  );
}
