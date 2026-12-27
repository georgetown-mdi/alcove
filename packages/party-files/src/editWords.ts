import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import {
  configFileArgument,
  shownCommandArgument,
  shownPath,
  wholeCommandArgument,
} from "./commandLine.ts";
import {
  IdentityFormatVersionError,
  signingIdentityRefusalReason,
} from "./signingIdentityFile.ts";

/** Why no identity loaded from a signing identity file: there is none, or the
 * load refused it with `error`. */
export type UnloadedIdentity =
  { kind: "missing" } | { kind: "refused"; error: unknown };

/** What each way an identity does not load says after "the signing
 * key". */
const UNLOADED_IDENTITY_REASONS = {
  missing: "is not there",
  newer: "was made by a newer version of Alcove",
  unmovable: "is in an older format",
  malformed: "is damaged or is not one Alcove made",
  unsignable: "is one Alcove cannot sign with on this computer",
  unreadable: "cannot be read",
} as const;

/** Which way an identity did not load. */
export type UnloadedIdentityKind = keyof typeof UNLOADED_IDENTITY_REASONS;

/** Which way `read` did not load, and why as what follows "the signing
 * key". */
export function unloadedIdentityReason(read: UnloadedIdentity): {
  kind: UnloadedIdentityKind;
  reason: string;
} {
  const kind = unloadedIdentityKind(read);
  return { kind, reason: UNLOADED_IDENTITY_REASONS[kind] };
}

function unloadedIdentityKind(read: UnloadedIdentity): UnloadedIdentityKind {
  if (read.kind === "missing") return "missing";
  const { error } = read;
  if (error instanceof IdentityFormatVersionError)
    return error.age === "newer" ? "newer" : "unmovable";
  return signingIdentityRefusalReason(error) ?? "unreadable";
}

/**
 * How a refusal or warning of an edit names the program making it and the
 * steps an operator of that program takes.
 */
export interface EditWords {
  /** The program, as the subject of a sentence. */
  editor: string;
  /** The step that makes the edit again, as the end of a sentence. */
  again: string;
  /** What to throw for an identity file `given`, shown as `named`, from which
   * no identity loaded (`read`). */
  unloadedIdentity: (file: {
    named: MessageWithOperatorText;
    given: string;
    configPath: string;
    read: UnloadedIdentity;
  }) => unknown;
  /** The step for an identity bound to another name than the agreed terms
   * state. The edit of the terms comes first: a new identity invalidates the
   * partner's pin. */
  reconcileIdentity: string;
  /** The step for an identity bound to a name the terms cannot state
   * (`reasonTermsCannotStateIdentity` in @alcove/linkage-terms), where only a
   * new identity helps. */
  rekeyIdentity: string;
  /** The command {@link reconcileIdentity} and {@link rekeyIdentity} call the
   * command below: it replaces the key `keyArgument` selects
   * (`signingKeyArgument`) with one for `termsIdentity`. Absent where neither
   * step names a command. */
  replaceIdentityCommand?: (
    keyArgument: string,
    termsIdentity: string,
  ) => string;
  /** What a partner who pinned a replaced identity does once they have
   * checked the new fingerprint. */
  partnerTrusts: string;
  /** A path as a warning holds it: escaped only where nothing escapes the
   * warning again. */
  shownPath: (filePath: string) => string;
  /** A party's name as a warning holds it, escaped as {@link shownPath} is. */
  shownName: (name: string) => string;
}

/** The words of `alcove config set`. */
export const CONFIG_SET_WORDS: Required<EditWords> = {
  editor: "alcove config set",
  again: "run the command again",
  unloadedIdentity: ({ named, given, configPath, read }) => {
    if (read.kind === "refused") return read.error;
    const message = messageWithOperatorText`no signing key file is at ${named}, the path given for signing.identity_file, so nothing was written. Create one there with the command below, then run this command again.`;
    return withCommandsToCopy(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      [
        `alcove signing fingerprint --identity-file=${shownCommandArgument(
          given,
        )}${configFileArgument(configPath)}`,
      ],
    );
  },
  reconcileIdentity:
    "Set linkage_terms.identity to the name the key is bound to, or " +
    "create a new key for the name in linkage_terms.identity with the " +
    "command below; a new key changes your fingerprint, so your partner " +
    "must pin the new one.",
  rekeyIdentity:
    "Create a new signing key for the name in linkage_terms.identity with " +
    "the command below, then have every partner pin the new fingerprint.",
  replaceIdentityCommand: (keyArgument, termsIdentity) =>
    `alcove signing fingerprint${keyArgument} --force --identity=${wholeCommandArgument(
      termsIdentity,
    )}`,
  partnerTrusts:
    "trust it on their side with 'alcove config set " +
    "signing.partner_fingerprint=FINGERPRINT', or accept a new invitation " +
    "you create with 'alcove invite'",
  shownPath,
  shownName: (name) => redactAndSanitizeForDisplay(name),
};
