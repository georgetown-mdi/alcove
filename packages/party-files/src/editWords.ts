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
 * identity". */
const UNLOADED_IDENTITY_REASONS = {
  missing: "is not there",
  newer: "was made by a newer version of Alcove",
  unmovable: "is in an older format",
  malformed: "is damaged or is not one Alcove made",
  unsignable: "holds a key Alcove cannot sign with on this computer",
  unreadable: "cannot be read",
} as const;

/** Which way an identity did not load. */
export type UnloadedIdentityKind = keyof typeof UNLOADED_IDENTITY_REASONS;

/** Which way `read` did not load, and why as what follows "the signing
 * identity". */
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
  /** What the program calls a signing identity: in full, and where the full
   * name came before. */
  signingIdentity: { full: string; short: string };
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
export const CONFIG_SET_WORDS: EditWords = {
  editor: "alcove config set",
  signingIdentity: { full: "signing identity", short: "identity" },
  again: "run the command again",
  unloadedIdentity: ({ named, given, configPath, read }) => {
    if (read.kind === "refused") return read.error;
    const message = messageWithOperatorText`no signing identity file is at ${named}, the path given for signing.identity_file, so nothing was written. Create one there with the command below, then run this command again.`;
    return withCommandsToCopy(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      [
        `alcove identity fingerprint --identity-file=${shownCommandArgument(
          given,
        )}${configFileArgument(configPath)}`,
      ],
    );
  },
  reconcileIdentity:
    "Set linkage_terms.identity to the name the identity is bound to, or " +
    "create a new identity with 'alcove identity fingerprint --force " +
    "--identity' under the terms identity; a new identity changes your " +
    "fingerprint, so your partner must pin the new one.",
  rekeyIdentity:
    "Create a new signing identity with 'alcove identity fingerprint --force " +
    "--identity' under a name linkage_terms.identity can hold, then have " +
    "every partner pin the new fingerprint.",
  partnerTrusts:
    "trust it on their side with 'alcove config set " +
    "signing.partner_fingerprint=FINGERPRINT', or accept a new invitation " +
    "you create with 'alcove invite'",
  shownPath,
  shownName: (name) => redactAndSanitizeForDisplay(name),
};
