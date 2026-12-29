import { NEW_INVITATION_REMEDY } from "@alcove/session/auth";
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
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { pathForSystem } from "@alcove/party-files/realPath";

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
  | "stored-key-unreadable"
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
  "stored-key-unreadable",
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

// Where the exchange has run, a key file kept from before the move to Vault is
// an older copy.
const STORE_CURRENT_KEY_FILE_STEP =
  "Store the exchange's current key file in the secret's key_file field, as " +
  "key_file=@PATH with the file's path (do not store an older copy: your " +
  "partner no longer accepts it)";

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
  "stored-contents": STORE_CURRENT_KEY_FILE_STEP,
  "stored-key-unreadable": STORE_CURRENT_KEY_FILE_STEP,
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
 * The clause that empties the secret where the {@link vaultStep} of `cause`,
 * which stores the current key file in it, cannot be taken; `undefined` for
 * any other step. A secret with no `key_file` field may be something else's.
 */
export function emptySecretClause(
  cause: KeyStoreFailureCause,
): string | undefined {
  if (cause !== "stored-contents" && cause !== "stored-key-unreadable")
    return undefined;
  const condition =
    cause === "stored-contents" ? " and nothing else uses this secret" : "";
  return `if you cannot${condition}, have the secret's current version deleted in Vault`;
}

/** The step to start again where the run cannot tell whether the secret holds a
 * key. */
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

/**
 * The step for an expired secret that a run read from its store of `kind`:
 * how each party gets the next one. The party that invites removes its key
 * file first, since `alcove invite` does not overwrite one.
 */
export function expiredStoredSecretRemedy(kind: KeyStoreKind = "file"): string {
  return (
    "Both parties must re-invite to establish a new shared secret: " +
    (kind === "vault"
      ? `${VAULT_RE_INVITE_CLAUSE}.`
      : "one party removes its expired key file and runs 'alcove invite' " +
        "(the offline form, with no URL), and the other runs 'alcove accept " +
        "INVITATION [INPUT_FILE]', which replaces its key file in place. " +
        "Each side's configuration is reused; only the secret is replaced.")
  );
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
 * {@link vaultStep}, with `then` after it, and the {@link emptySecretClause}.
 * `alcove accept` reads the key it replaces, so the new invitation goes into
 * the emptied secret.
 */
export function vaultRunSteps(
  cause: KeyStoreFailureCause,
  then?: string,
): string {
  const step = `${vaultStep(cause)}${then === undefined ? "" : `, ${then}`}.`;
  const ifNot = emptySecretClause(cause);
  return ifNot === undefined
    ? step
    : `${step} ${sentenceStart(ifNot)}, then ${VAULT_RE_INVITE_EMPTY_CLAUSE}.`;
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
  /** The preposition between the key and the store's location: "at" a path. */
  readonly place: string;
  /** The preposition between "saved" and the store's location: "to" a path. */
  readonly savedPlace: string;
  /** That a run saved its key, as a verb phrase naming no location. */
  readonly savedOwnKey: string;
  /** That the rotated key was saved, at the location `shown`, as a clause that
   * starts a sentence. */
  readonly saved: (shown: Displayable) => string;
  /** What a configuration and a saved key both are, after the two are named. */
  readonly savedWithConfiguration: string;
  /** To keep the rotated key at the location `shown`, as a clause. */
  readonly kept: (shown: Displayable) => string;
  /** The sentence, led by a space, to keep a saved key file private; empty for
   * a store that is no file. */
  readonly keepPrivate: string;
  /** The store's location in full, not escaped: an absolute path for a key
   * file's. */
  readonly fullLocation: (location: string) => string;
}

const KEY_STORE_WORDS: { readonly [K in KeyStoreKind]: KeyStoreWords } = {
  file: {
    noun: "key file",
    lead: "the key file at ",
    fix: () => "Fix the key file's location or permissions",
    place: "at",
    savedPlace: "to",
    savedOwnKey: "saved its key file",
    saved: (shown) => `The key file ${shown} was saved`,
    savedWithConfiguration: "are on disk",
    kept: (shown) => `keep ${shown}`,
    keepPrivate: " Keep the key file private.",
    fullLocation: pathForSystem,
  },
  vault: {
    noun: "Vault secret",
    lead: "",
    fix: vaultStep,
    place: "in",
    savedPlace: "in",
    savedOwnKey: "saved its key in the Vault secret",
    saved: (shown) => `The rotated key was saved in ${shown}`,
    savedWithConfiguration: "are saved",
    kept: (shown) => `keep the rotated key in ${shown}`,
    keepPrivate: "",
    fullLocation: (location) => location,
  },
};

/** How messages name a store of `kind`, the key file where none is given. */
export function keyStoreWords(kind: KeyStoreKind = "file"): KeyStoreWords {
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
