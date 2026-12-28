import { NEW_INVITATION_REMEDY } from "@alcove/core/auth";
import { NEW_SHARED_SECRET_STEP } from "@alcove/failure-causes/checkProblem";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  type MessageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";

/** Which store a run keeps its key in. */
export type KeyStoreKind = "file" | "vault";

/**
 * A key store's refusal of a write: the stored contents changed after this
 * run read them, as when another copy of the same exchange is running, or an
 * exclusive write found contents already stored.
 */
export class KeyStoreWriteConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyStoreWriteConflictError";
  }
}

/**
 * Why a key store's read or write failed, so its failure names the one step
 * for that cause.
 */
export type KeyStoreFailureCause =
  | "conflict"
  | "sign-in"
  | "policy"
  | "untrusted-certificate"
  | "unreachable"
  | "stored-contents"
  | "stored-key-not-json"
  | "stored-key-malformed"
  | "stored-key-newer"
  | "other";

const KEY_STORE_FAILURE = annotationKey<{
  cause: KeyStoreFailureCause;
  happened: string;
}>("key store failure");

/**
 * Record on `err` the `cause` of a key store's failure and what `happened`:
 * its message without the step, for a message that states its own step.
 */
export function markKeyStoreFailure<E extends object>(
  err: E,
  cause: KeyStoreFailureCause,
  happened: string,
): E {
  return annotate(err, KEY_STORE_FAILURE, { cause, happened });
}

/** What {@link markKeyStoreFailure} recorded on `err`, else `undefined`. */
export function keyStoreFailureOf(
  err: unknown,
): { cause: KeyStoreFailureCause; happened: string } | undefined {
  return annotationOf(err, KEY_STORE_FAILURE);
}

/** The causes that are about what the secret holds. */
const SECRET_CONTENTS_CAUSES: ReadonlySet<KeyStoreFailureCause> = new Set([
  "stored-contents",
  "stored-key-not-json",
  "stored-key-malformed",
  "stored-key-newer",
]);

/**
 * {@link keyStoreFailureOf} where the read reached the secret and cannot use
 * what it holds, for a command whose step for that is not a run's.
 */
export function secretContentsFailureOf(
  err: unknown,
): ReturnType<typeof keyStoreFailureOf> {
  const failure = keyStoreFailureOf(err);
  return failure !== undefined && SECRET_CONTENTS_CAUSES.has(failure.cause)
    ? failure
    : undefined;
}

/** The step, as a clause, that puts the local key file's key in the secret. */
export const STORE_KEY_FILE_STEP =
  "Store the key file's contents in the secret's key_file field, as " +
  "key_file=@.alcove.key";

const VAULT_STEPS: { readonly [C in KeyStoreFailureCause]: string } = {
  conflict: "Stop the other copy of this exchange",
  "sign-in": "Check that the Vault role is bound to this pod's service account",
  policy:
    "Check that the Vault policy grants read and update on the secret (and " +
    "create to store its first key)",
  "untrusted-certificate":
    "Trust the CA that signed Vault's certificate: name its certificate " +
    "file in the NODE_EXTRA_CA_CERTS environment variable",
  unreachable: "Check the Vault address, and that this pod can reach it",
  "stored-contents": STORE_KEY_FILE_STEP,
  "stored-key-not-json": STORE_KEY_FILE_STEP,
  "stored-key-malformed":
    "Repair the key in the secret's key_file field (do not put an older " +
    "copy in its place)",
  "stored-key-newer": "Run the newer version of Alcove that wrote the key",
  other: "Check the key_store address, mount and path",
};

/**
 * The step to start again on a Vault run, as a clause after a colon, where the
 * secret holds a key: `alcove accept` takes a new invitation into it in
 * place, which needs no delete the run's Vault policy does not grant.
 */
export const VAULT_RE_INVITE_CLAUSE =
  "run 'alcove accept INVITATION' with a new invitation from your partner, " +
  "which replaces the key in the secret";

/**
 * The same step where the secret holds no key: an offline `alcove accept`
 * writes a key file there, so the new invitation goes through
 * `alcove exchange --invitation`, which writes the key into the secret.
 */
export const VAULT_RE_INVITE_EMPTY_CLAUSE =
  "run 'alcove exchange --invitation INVITATION' with a new invitation from " +
  "your partner, which writes the key to the secret";

/**
 * The step where the secret holds something a run cannot use and its own step
 * cannot be taken: `alcove accept` reads the key it replaces, so the secret is
 * emptied first.
 */
const VAULT_KEY_LOST_STEP =
  "if you cannot, have the secret's current version deleted in Vault, then " +
  VAULT_RE_INVITE_EMPTY_CLAUSE;

/** The same step where the run cannot tell whether the secret holds a key. */
export const VAULT_RE_INVITE_EITHER_CLAUSE =
  "run 'alcove accept INVITATION' with a new invitation from your partner if " +
  "the secret holds a key, which replaces it, or 'alcove exchange " +
  "--invitation INVITATION' with that invitation if the secret holds none, " +
  "which writes the key to it";

/** What a run knows of a Vault secret when it names the step to start again. */
export type VaultSecretState = "holds-key" | "empty" | "unknown";

const VAULT_RE_INVITE_CLAUSES: { readonly [S in VaultSecretState]: string } = {
  "holds-key": VAULT_RE_INVITE_CLAUSE,
  empty: VAULT_RE_INVITE_EMPTY_CLAUSE,
  unknown: VAULT_RE_INVITE_EITHER_CLAUSE,
};

/**
 * The step for a shared secret no exchange can use, on a run whose key is in a
 * store of `kind`: {@link NEW_INVITATION_REMEDY} for the key file, and for
 * Vault the clause for what the run knows of the `secret`.
 */
export function newInvitationRemedy(
  kind: KeyStoreKind = "file",
  secret: VaultSecretState = "unknown",
): string {
  return kind === "vault"
    ? `${sentenceStart(VAULT_RE_INVITE_CLAUSES[secret])}.`
    : NEW_INVITATION_REMEDY;
}

/**
 * The step to start again on an online `alcove invite` or `alcove accept` that
 * left no configuration, where `alcove exchange --invitation` has none to run
 * from: {@link NEW_INVITATION_REMEDY} for the key file, and for Vault the same
 * two commands with the run's Vault flags.
 */
export function newSetupRemedy(kind: KeyStoreKind = "file"): string {
  return kind === "vault"
    ? "Ask your partner for a new invitation and accept it with 'alcove " +
        "accept' and the same Vault flags as this run, or create one with " +
        "'alcove invite' and those flags and have your partner accept it."
    : NEW_INVITATION_REMEDY;
}

/** The clause for a key file that is not at the path the command read. */
export const KEY_FILE_ELSEWHERE_STEP =
  "if your key file is elsewhere, name it with --key-file";

/** The start of the step for something at the key file's path that is no key
 * file: name the one elsewhere, or clear the path. What follows depends on the
 * command. What is there is kept, since it may hold the only copy of the
 * shared secret or lead to it. */
export const NO_KEY_FILE_AT_PATH_STEP = `${KEY_FILE_ELSEWHERE_STEP}; otherwise move what is at that path aside`;

/** The clause that makes a damaged key file usable. The partner refuses the
 * secret of a copy from before the last run. */
export const REPAIR_KEY_FILE_STEP =
  "repair the key file (do not put an older copy in its place)";

/** The key file problems whose step ends in a new shared secret. */
export type KeyFileWithoutKey = "missing" | "not-a-file" | "malformed";

/**
 * The step where the key file cannot be made usable, by its `problem`: a new
 * shared secret, with a damaged file or whatever is at the path moved aside
 * first, since `alcove invite` writes over neither.
 */
export function keyFileLostStep(problem: KeyFileWithoutKey): string {
  switch (problem) {
    case "missing":
      return `If you cannot, ${NEW_SHARED_SECRET_STEP}`;
    case "not-a-file":
      return (
        "If you cannot, move what is at the key file's path aside and " +
        NEW_SHARED_SECRET_STEP
      );
    case "malformed":
      return `If you cannot, move it aside and ${NEW_SHARED_SECRET_STEP}`;
  }
}

/**
 * The step for a key file path that holds no key a run can use: a key file
 * elsewhere is named with `--key-file`, a damaged one is repaired, and
 * anything else at the path is moved aside before the new invitation. Where
 * nothing is there (`missing`), an invitation the partner already sent is used
 * with `alcove exchange --invitation`.
 */
export function keyFileStep(problem: KeyFileWithoutKey): string {
  switch (problem) {
    case "missing":
      return (
        `${KEY_FILE_ELSEWHERE_STEP}; if your partner sent you an ` +
        "invitation, run alcove exchange --invitation with it, which saves " +
        `the key; otherwise ${NEW_SHARED_SECRET_STEP}`
      );
    case "not-a-file":
      return `${NO_KEY_FILE_AT_PATH_STEP} and ${NEW_SHARED_SECRET_STEP}`;
    case "malformed":
      return (
        `${KEY_FILE_ELSEWHERE_STEP}; otherwise ${REPAIR_KEY_FILE_STEP}. ` +
        keyFileLostStep(problem)
      );
  }
}

/** The secret a step names in place of one that already holds a key. */
export const VAULT_SECRET_FOR_NEW_KEY =
  "a secret that holds no key and that your Vault policy covers";

/**
 * The step, as a clause, that makes room for a key where the secret the
 * configuration at `configPath` names already holds another.
 */
export function vaultSecretForNewKeyStep(
  configPath: string,
): MessageWithOperatorText {
  return messageWithOperatorText`set key_store.path in ${operatorSuppliedText(
    configPath,
  )} to ${VAULT_SECRET_FOR_NEW_KEY}, or have this secret's current version deleted in Vault`;
}

/** The step a Vault failure of `cause` names, as a clause. */
export function vaultStep(cause: KeyStoreFailureCause): string {
  return VAULT_STEPS[cause];
}

/**
 * The steps of a run stopped by a Vault failure of `cause`, as sentences:
 * {@link vaultStep}, with `then` after it, and the step where a key that
 * cannot be read cannot be put right.
 */
export function vaultRunSteps(
  cause: KeyStoreFailureCause,
  then?: string,
): string {
  const step = `${vaultStep(cause)}${then === undefined ? "" : `, ${then}`}.`;
  return cause === "stored-key-not-json" || cause === "stored-key-malformed"
    ? `${step} ${sentenceStart(VAULT_KEY_LOST_STEP)}.`
    : step;
}

/**
 * `location` as a message appends it to the failure text `happened`: a Vault
 * secret's location ends in " at <address>", and that ending is dropped where
 * `happened` already names the address; any other location whole.
 */
export function locationBesideFailure(
  happened: string,
  location: string,
): string {
  const at = location.lastIndexOf(" at ");
  if (at < 0) return location;
  const address = location.slice(at + " at ".length);
  return /^https?:\/\/\S+$/.test(address) && happened.includes(address)
    ? location.slice(0, at)
    : location;
}

/** How messages name a store of one kind. */
export interface KeyStoreWords {
  /** The store's noun, as in "this key file". */
  readonly noun: string;
  /**
   * What names the store ahead of its location: "the key file at " before a
   * path; nothing before a Vault secret's location, which names itself.
   */
  readonly lead: string;
  /** The step a write that fails during a run names, for its cause. */
  readonly fix: (cause: KeyStoreFailureCause) => string;
}

const KEY_STORE_WORDS: { readonly [K in KeyStoreKind]: KeyStoreWords } = {
  file: {
    noun: "key file",
    lead: "the key file at ",
    fix: () => "Fix the key file's location or permissions",
  },
  vault: {
    noun: "Vault secret",
    lead: "",
    // The run read a key from the secret when it began, so a key file kept
    // from before the move to Vault is an older copy.
    fix: (cause) =>
      vaultStep(
        cause === "stored-key-not-json" ? "stored-key-malformed" : cause,
      ),
  },
};

/** How messages name a store of `kind`. */
export function keyStoreWords(kind: KeyStoreKind): KeyStoreWords {
  return KEY_STORE_WORDS[kind];
}

/**
 * The step a failed write to a store of `kind` names: the key file's one
 * step, or the one for the cause of `failure`.
 */
export function keyStoreFix(kind: KeyStoreKind, failure: unknown): string {
  const cause =
    failure instanceof KeyStoreWriteConflictError
      ? "conflict"
      : (keyStoreFailureOf(failure)?.cause ?? "other");
  return KEY_STORE_WORDS[kind].fix(cause);
}

/** `text` with its first letter capitalized, to start a sentence. */
export function sentenceStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
