import { describe, expect, test } from "vitest";

import { ConnectionError, RoundCapacityError } from "@alcove/errors/errors";
import { markFailureCause } from "@alcove/core/failureCause";

import {
  JobApiRequestError,
  RelayedTerminalError,
} from "@psi/jobClient/serverJobExchangeDriver";
import { SFTP_SIGN_IN_REFUSED_TITLE, failureFor } from "@exchange/runFailure";
import { BrowserSftpPasswordMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";

import type { ExchangeErrorCategory } from "@psi/exchangeLifecycle";

// A failure two families of copy can state takes the first one's, which an
// alert reads as its title. Some of these pairs of category and error reach no
// alert today; they fix the order all the same.

const relayedTermsChange = new RelayedTerminalError("the terms changed");
relayedTermsChange.termsChange = {
  proposalWritten: false,
  delta: {
    received: undefined,
    sent: undefined,
    partnerDeduplicate: undefined,
    otherTerms: [],
  },
};

describe("a failure two families can state", () => {
  test.each<[string, ExchangeErrorCategory, unknown, string]>([
    [
      "a busy console before a lost write",
      "output",
      new JobApiRequestError(409, "busy"),
      "This console is already running an exchange",
    ],
    [
      "a lost write before a refusal this browser raised",
      "output",
      new RoundCapacityError("too many values", "terms-exchange"),
      "Results unavailable",
    ],
    [
      "a refused SFTP sign-in before a configuration fault",
      "config",
      new BrowserSftpPasswordMissingError(),
      SFTP_SIGN_IN_REFUSED_TITLE,
    ],
    [
      "a relayed terms change before a configuration fault",
      "config",
      relayedTermsChange,
      "Your partner's linkage terms changed",
    ],
    [
      "a failed partner check before a connection cause",
      "security",
      markFailureCause(new ConnectionError("refused", "security"), {
        kind: "partner-channel-not-reliable",
      }),
      "Could not verify your partner",
    ],
  ])("%s", (_order, category, error, title) => {
    expect(failureFor(category, error).title).toBe(title);
  });
});
