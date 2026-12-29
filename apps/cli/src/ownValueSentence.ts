import { failureCauseSentence } from "@alcove/failure-causes/failureCause";
import { markOwnValue } from "@alcove/untrusted-text/operatorSuppliedText";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

/**
 * The catalog's sentence for `cause`, whose path or username is one only this
 * party chooses, with that value marked as the operator's, so it shows with
 * single backslashes.
 */
export function sentenceWithOwnValue(
  cause: FailureCauseOfKind<
    | "key-file-unusable"
    | "result-file-not-written"
    | "sftp-sign-in-refused"
    | "sftp-sign-in-unfinished"
  >,
): MessageWithOperatorText {
  return markOwnValue(
    failureCauseSentence(cause),
    "username" in cause ? cause.username : cause.path,
  );
}
