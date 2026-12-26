import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";

/** What a run fails with once a WebSocket relay has paired it with a partner
 * that did not answer, and no other arrived within its wait. */
export function relayUnansweredError(): ConnectionError {
  const cause = {
    kind: "relay-connection-failed",
    failure: "partner-not-started",
  } as const;
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
}
