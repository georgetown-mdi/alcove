import { annotate, annotationKey, annotationOf } from "@alcove/core";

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
  "conflict" | "sign-in" | "policy" | "unreachable" | "other";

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

const VAULT_STEPS: { readonly [C in KeyStoreFailureCause]: string } = {
  conflict: "Stop the other copy of this exchange",
  "sign-in": "Check that the Vault role is bound to this pod's service account",
  policy: "Check that the Vault policy grants read and update on the secret",
  unreachable: "Check the Vault address, and that this pod can reach it",
  other: "Check the key_store address, mount and path",
};

/** The step a Vault failure of `cause` names. */
export function vaultStep(cause: KeyStoreFailureCause): string {
  return VAULT_STEPS[cause];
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
  /** The step a failed write names, for its cause. */
  readonly fix: (cause: KeyStoreFailureCause) => string;
}

const KEY_STORE_WORDS: { readonly [K in KeyStoreKind]: KeyStoreWords } = {
  file: {
    noun: "key file",
    lead: "the key file at ",
    fix: () => "Fix the key file's location or permissions",
  },
  vault: { noun: "Vault secret", lead: "", fix: vaultStep },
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
