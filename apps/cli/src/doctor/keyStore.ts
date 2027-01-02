// `alcove doctor key-store`: the checks of the Vault secret a `key_store`
// block names. They sign in as a run does, read the secret as a run does, and
// ask Vault whether the token may make the write a run makes, without making
// it. Vault's own answer text stays in the summary, which the JSON verdict
// withholds. Full behavior: docs/CLI.md, "Checking the Vault key store", and
// docs/spec/CLI_DOCTOR.md.

import type { KeyFile } from "../keyFile";
import {
  keyStoreFailureOf,
  vaultRunSteps,
  type KeyStoreFailureCause,
} from "../keyStoreWords";
import type { VaultKeyStore } from "../vaultKeyStore";
import type { DoctorCheckRecord, DoctorReport } from "./verdict";
import { fail, ok, padSkipped } from "./verdict";

/** The `key-store` mode's check ids, in the order they run. */
export const KEY_STORE_CHECK_IDS = [
  "sign_in",
  "read",
  "write_permission",
] as const;

type KeyStoreCheckId = (typeof KEY_STORE_CHECK_IDS)[number];

const KEY_STORE_CHECK_NAMES: Record<KeyStoreCheckId, string> = {
  sign_in: "signing in to Vault",
  read: "reading the secret",
  write_permission: "checking the write permission",
};

/** What the checks call on the store. */
export type KeyStoreChecking = Pick<
  VaultKeyStore,
  "location" | "policyPath" | "signIn" | "load" | "secretCapabilities"
>;

const RUN_AGAIN = "then run this check again";

const CAUSE_MEANINGS: { readonly [C in KeyStoreFailureCause]: string } = {
  "sign-in":
    "Vault refused the sign-in with this pod's service account token for " +
    "the role key_store.auth.role names.",
  unreachable: "this host did not reach Vault at the key_store address.",
  "untrusted-certificate":
    "Vault's TLS certificate is not signed by a certificate authority this " +
    "host trusts.",
  policy: "the Vault policy does not allow this run to read the secret.",
  "stored-contents": "the secret does not hold a key file a run can read.",
  "stored-key-unreadable": "a run has no key to start from.",
  "stored-key-newer": "a run of this version has no key to start from.",
  conflict: "Vault did not complete the request.",
  other: "Vault did not complete the request.",
};

/**
 * The failure record of `id` for a key store failure, or the failure itself
 * rethrown where the store did not classify it, so the command reports it as
 * any other.
 */
function failureCheck(
  id: KeyStoreCheckId,
  err: unknown,
  meanings: Partial<Record<KeyStoreFailureCause, string>> = {},
  actions: Partial<Record<KeyStoreFailureCause, string>> = {},
): DoctorCheckRecord {
  const failure = keyStoreFailureOf(err);
  if (failure === undefined) throw err;
  return fail(
    id,
    `${failure.happened}.`,
    meanings[failure.cause] ?? CAUSE_MEANINGS[failure.cause],
    actions[failure.cause] ?? vaultRunSteps(failure.cause, RUN_AGAIN),
  );
}

/** The read's record, and whether it found a key: unknown where it failed. */
type ReadOutcome = { check: DoctorCheckRecord; found: boolean | undefined };

async function readCheck(store: KeyStoreChecking): Promise<ReadOutcome> {
  let keyFile: KeyFile | undefined;
  try {
    keyFile = await store.load();
  } catch (err) {
    return { check: failureCheck("read", err), found: undefined };
  }
  if (keyFile !== undefined)
    return {
      check: ok("read", `read the key in ${store.location}.`),
      found: true,
    };
  return {
    check: fail(
      "read",
      `${store.location} holds no key.`,
      "a run has no key to start from.",
      "Run 'alcove exchange --invitation INVITATION' with your partner's " +
        "invitation to store its key there, or, if you already have a key " +
        "file, move its key into this secret with 'alcove config move-key', " +
        `${RUN_AGAIN}. If you gave --config-file here, give it to that ` +
        "command too.",
    ),
    found: false,
  };
}

/**
 * The write a run makes: `update` where the secret holds a key, as each
 * rotation writes it, and `create` where it holds none, as the first key is
 * stored.
 */
function writePermissionCheck(
  store: KeyStoreChecking,
  capabilities: readonly string[],
  required: "update" | "create",
): DoctorCheckRecord {
  if (capabilities.includes(required) || capabilities.includes("root"))
    return ok(
      "write_permission",
      `Vault grants ${required} on ${store.policyPath}; nothing was written.`,
    );
  return fail(
    "write_permission",
    `Vault does not grant ${required} on ${store.policyPath}.`,
    required === "update"
      ? "the Vault policy does not allow the update a run makes when it " +
          "stores the rotated key."
      : "the Vault policy does not allow the create that stores the " +
          "secret's first key.",
    `Add ${required} to the policy's capabilities on ${store.policyPath}, ` +
      `${RUN_AGAIN}.`,
  );
}

/**
 * Run the `key-store` checks against `store`: sign in, read the secret, then
 * ask Vault whether the token may make the write a run makes. Nothing is
 * written to the secret. A failed sign-in stops the run; a failed read does
 * not, since the write permission is asked of Vault apart from the secret.
 */
export async function runKeyStoreChecks(
  store: KeyStoreChecking,
): Promise<DoctorReport> {
  const checks: DoctorCheckRecord[] = [];
  const report = (): DoctorReport => ({
    mode: "key-store",
    checks: padSkipped(checks, KEY_STORE_CHECK_IDS, KEY_STORE_CHECK_NAMES),
  });

  try {
    await store.signIn();
  } catch (err) {
    checks.push(failureCheck("sign_in", err));
    return report();
  }
  checks.push(ok("sign_in", "signed in to Vault."));

  const read = await readCheck(store);
  checks.push(read.check);

  let capabilities: readonly string[];
  try {
    capabilities = await store.secretCapabilities();
  } catch (err) {
    checks.push(
      failureCheck(
        "write_permission",
        err,
        {
          policy:
            "Vault refused to state what this run's token may do, so " +
            "whether the policy allows the write a run makes is not known.",
          other: "Vault did not state what this run's token may do.",
        },
        {
          policy:
            "Check that the role's token policies allow update on " +
            `sys/capabilities-self, ${RUN_AGAIN}.`,
        },
      ),
    );
    return report();
  }
  checks.push(
    writePermissionCheck(
      store,
      capabilities,
      read.found === false ? "create" : "update",
    ),
  );
  return report();
}
