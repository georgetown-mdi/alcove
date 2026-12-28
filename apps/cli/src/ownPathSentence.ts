import { failureCauseSentence } from "@alcove/failure-causes/failureCause";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

/**
 * The catalog's sentence for `cause`, whose path is one only this party
 * chooses, with that path marked as the operator's, so a Windows path shows
 * with single backslashes.
 */
export function sentenceWithOwnPath(
  cause: FailureCauseOfKind<"key-file-unusable" | "result-file-not-written">,
): MessageWithOperatorText {
  const sentence = failureCauseSentence(cause);
  const at = sentence.indexOf(cause.path);
  return messageWithOperatorText`${sentence.slice(0, at)}${operatorSuppliedText(
    cause.path,
  )}${sentence.slice(at + cause.path.length)}`;
}
