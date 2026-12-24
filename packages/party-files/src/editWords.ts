import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { UsageError } from "@alcove/errors/errors";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import { configFileArgument, shownCommandArgument } from "./commandLine.ts";

/**
 * How a refusal or warning of an edit names the program making it and the
 * steps an operator of that program takes.
 */
export interface EditWords {
  /** The program, as the subject of a sentence. */
  editor: string;
  /** The step that makes the edit again, as the end of a sentence. */
  again: string;
  /** The refusal of an identity file `given`, shown as `named`, where there is
   * none. */
  noIdentityFile: (file: {
    named: MessageWithOperatorText;
    given: string;
    configPath: string;
  }) => UsageError;
  /** What a partner who pinned a replaced identity does once they have
   * checked the new fingerprint. */
  partnerTrusts: string;
}

/** The words of `alcove config set`. */
export const CONFIG_SET_WORDS: EditWords = {
  editor: "alcove config set",
  again: "run the command again",
  noIdentityFile: ({ named, given, configPath }) => {
    const message = messageWithOperatorText`no signing identity file is at ${named}, the path --identity-file names, so nothing was written. Create one there with the command below, then run this command again.`;
    return withCommandsToCopy(
      keepOperatorSuppliedText(new UsageError(message.text), message),
      [
        `alcove identity fingerprint --identity-file=${shownCommandArgument(
          given,
        )}${configFileArgument(configPath)}`,
      ],
    );
  },
  partnerTrusts:
    "trust it on their side with alcove config set --partner-fingerprint, " +
    "or accept a new invitation you create with alcove invite",
};
