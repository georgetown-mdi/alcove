// A signing key kept in a folder a shared-folder exchange shares with the
// partner, in the sentences the command line warns with during a run and the
// console before one, so a person reads one account of it.

/** What the partner can do with the key. */
export const SHARED_SIGNING_KEY_CONSEQUENCE =
  "Your partner can read its private key and sign as you, and may already " +
  "have a copy.";

/** {@link SHARED_SIGNING_KEY_CONSEQUENCE} for more than one key. */
export const SHARED_SIGNING_KEYS_CONSEQUENCE =
  "Your partner can read their private keys and sign as you, and may already " +
  "have copies.";

/** The first step of replacing the key, without its end. */
export const REPLACE_SHARED_SIGNING_KEY =
  "To replace it, move its file out of the shared folder";

/** {@link REPLACE_SHARED_SIGNING_KEY} for a key in more than one file. */
export const REPLACE_SHARED_SIGNING_KEY_COPIES =
  "To replace it, move each of its files out of the shared folder";

/** What a new key costs. */
export const NEW_SIGNING_KEY_TRUST =
  "Each partner must then trust the new key's fingerprint.";

/** What to do with a key there that is not the one in use, which needs no
 * replacement. */
export const UNUSED_SHARED_SIGNING_KEY_REMEDY =
  "Move its file out of the shared folder, or remove it if you do not use it. " +
  "Any partner who trusts its fingerprint should trust the key you sign with " +
  "afterwards instead.";

/** {@link UNUSED_SHARED_SIGNING_KEY_REMEDY} for more than one such key. */
export const UNUSED_SHARED_SIGNING_KEYS_REMEDY =
  "Move their files out of the shared folder, or remove the ones you do not " +
  "use. Any partner who trusts one of their fingerprints should trust the key " +
  "you sign with afterwards instead.";
