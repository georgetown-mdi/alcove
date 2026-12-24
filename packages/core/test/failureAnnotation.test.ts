import { describe, expect, test } from "vitest";

import {
  ConnectionError,
  isPeerWaitTimeout,
  markPeerWaitTimeout,
  markStatesItsOwnNextStep,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  markFailureCause,
  type FailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  partnerCertificateCondition,
  withPartnerCertificateCondition,
} from "../src/records/signingIdentity.ts";

// Each marker on a failure, read through each wrap a failure meets on its
// way to a command boundary: bare, an Error holding it as its cause, and the
// message bridge's transport-kind ConnectionError.
describe("each failure annotation through each wrap", () => {
  const wraps: ReadonlyArray<[string, (err: Error) => unknown]> = [
    ["bare", (err) => err],
    ["behind an Error", (err) => new Error("the run failed", { cause: err })],
    [
      "behind a transport wrap",
      (err) =>
        new ConnectionError("the message send failed", "transport", {
          cause: err,
        }),
    ],
  ];
  const cause: FailureCause = {
    kind: "partner-never-arrived",
    channel: "sftp",
  };
  const markers: ReadonlyArray<
    [string, (err: Error) => Error, (err: unknown) => unknown, unknown]
  > = [
    [
      "failure cause",
      (err) => markFailureCause(err, cause),
      failureCauseOf,
      cause,
    ],
    ["peer wait timeout", markPeerWaitTimeout, isPeerWaitTimeout, true],
    [
      "partner certificate condition",
      (err) => withPartnerCertificateCondition(err, "divergent"),
      partnerCertificateCondition,
      "divergent",
    ],
    [
      "states its own next step",
      markStatesItsOwnNextStep,
      statesItsOwnNextStep,
      true,
    ],
  ];
  for (const [marker, mark, read, expected] of markers)
    for (const [wrap, wrapped] of wraps)
      test(`${marker}, ${wrap}`, () => {
        expect(read(wrapped(mark(new Error("failed"))))).toEqual(expected);
        expect(read(wrapped(new Error("failed")))).not.toEqual(expected);
      });
});
