import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import {
  configFileArgument,
  shownCommandArgument,
  shownPath,
} from "./commandLine.ts";

/** Why no identity loaded from a signing identity file: there is none, or the
 * load refused it with `error`. */
export type UnloadedIdentity =
  { kind: "missing" } | { kind: "refused"; error: unknown };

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
  /** Why no identity loaded, as what follows "the signing identity". */
  unloadedReason: (read: UnloadedIdentity) => string;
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
  unloadedReason: (read) =>
    read.kind === "refused"
      ? `could not be read (${sanitizeErrorForDisplay(read.error)})`
      : "is not there",
  partnerTrusts:
    "trust it on their side with 'alcove config set " +
    "signing.partner_fingerprint=FINGERPRINT', or accept a new invitation " +
    "you create with 'alcove invite'",
  shownPath,
  shownName: (name) => redactAndSanitizeForDisplay(name),
};
