import { describe, expect, test } from "vitest";

import {
  COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
  MATCHES_OVER_LIMIT_REMEDY,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_LEFT_BEFORE_START_REMEDY,
  PARTNER_RELAY_SETTINGS,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  failureCauseSentence,
  markFailureCause,
  partnerConnectionClosedError,
  setOverLimitError,
  turnCredentialNotMintedRemedy,
} from "@alcove/failure-causes/failureCause";
import {
  RELAY_ALERT_MAX_WORDS,
  relayStepFaults,
} from "@alcove/failure-causes/testing/relayStepRule";
import { ConnectionError } from "@alcove/errors/errors";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  defaultRelayOffStep,
  noDirectConnectionStep,
  webFailureMessage,
  webRemedyForCause,
} from "@exchange/webFailureRemedy";

import { BrowserSftpConnectTimeoutError } from "@psi/transport/browserSsh/browserSftpTransport";
import { BrowserSshConnectionsRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { TEMPORARY_CONNECTION_PROBLEM } from "@console/consoleFailureCause";
import { failureFor } from "@exchange/runFailure";
import { savedRelayStep } from "@psi/transport/relayStep";

import { relayUnansweredError } from "../../utils/relayUnanswered";

import type {
  FailureCause,
  NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import type { NoDirectConnectionSeat } from "@exchange/webFailureRemedy";
import type { RelayFix } from "@psi/transport/relayStep";

const SPLIT =
  "Split the input into smaller files and run one exchange for each.";

test("the TURN provider causes name the saved exchange's own fields, and share the network step", () => {
  expect(
    webRemedyForCause({
      kind: "turn-key-refused",
      provider: "cloudflare",
      status: 403,
    }),
  ).toBe(
    'Check the "Cloudflare TURN key id" and the "Cloudflare TURN key API ' +
      "token\" under Connection settings on this exchange's page, then run " +
      "it again.",
  );
  expect(
    webRemedyForCause({
      kind: "turn-key-refused",
      provider: "cloudflare",
      status: 404,
    }),
  ).toBe(
    "The key may have been deleted. Check the " +
      '"Cloudflare TURN key id" under Connection settings on this ' +
      "exchange's page, then run it again.",
  );
  const unreachable = {
    kind: "turn-credential-not-minted",
    provider: "cloudflare",
    failure: "no-connection",
  } as const;
  expect(webRemedyForCause(unreachable)).toBe(
    turnCredentialNotMintedRemedy(unreachable),
  );
  expect(
    webRemedyForCause({
      kind: "turn-credential-not-minted",
      provider: "cloudflare",
      failure: "refused",
      status: 502,
    }),
  ).toBe("Run the exchange again later.");
});

test("what a partner's app calls its relay names this app's switch in its own words", () => {
  expect(PARTNER_RELAY_SETTINGS).toContain(
    `"${DEFAULT_RELAY_SWITCH_LABEL}" in the web app`,
  );
});

const INVITER_FIRST =
  "then choose Try again and keep this page open. If they cannot, choose " +
  "Start over with a fresh invitation, ";
const ACCEPT_THE_NEW_ONE =
  "If they send a new invitation, accept that one instead and ";
const START_TOGETHER =
  "Ask your partner to start their side again when you start yours. ";
const RUN_AND_ASK =
  "then choose Run exchange when your partner runs theirs. If that does not " +
  "connect you, ask them to turn on a relay too.";
const SAVE = "choose Save connection settings, ";

describe("the step for a run whose networks let no direct connection open", () => {
  test.each<{
    seat: NoDirectConnectionSeat;
    relay: NoDirectConnectionRelay;
    siteRelayOff?: true;
    step: string;
  }>([
    {
      seat: "inviter",
      relay: "none",
      siteRelayOff: true,
      step:
        `Ask your partner to turn on a relay, ${INVITER_FIRST}turn on "Use ` +
        "this site's relay server\" under Connection settings, and send the " +
        "new invitation.",
    },
    {
      seat: "inviter",
      relay: "none",
      step:
        `Ask your partner to turn on a relay, ${INVITER_FIRST}choose "Set a ` +
        'relay" under Connection settings, and send the new invitation.',
    },
    {
      seat: "inviter",
      relay: "left-out",
      step:
        `Ask your partner to turn on a relay, ${INVITER_FIRST}add your ` +
        "relay's host to Allowed relays, and send the new invitation.",
    },
    {
      seat: "inviter",
      relay: "turn",
      step:
        `Ask your partner to turn on a relay too, ${INVITER_FIRST}check your ` +
        "relay's address under Connection settings or set another, and send " +
        "the new invitation.",
    },
    {
      seat: "inviter",
      relay: "websocket",
      step:
        `Ask your partner to turn on a relay too, ${INVITER_FIRST}check the ` +
        "WebSocket relay url under Connection settings or add a TURN server, " +
        "and send the new invitation.",
    },
    {
      seat: "acceptor",
      relay: "none",
      siteRelayOff: true,
      step:
        'Turn on "Use this site\'s relay server" below, ask your partner to ' +
        "start their side again, then choose Try again. " +
        `${ACCEPT_THE_NEW_ONE}turn the relay on there.`,
    },
    {
      seat: "acceptor",
      relay: "none",
      step:
        `Choose Change connection settings, then "Set a relay". ` +
        `${START_TOGETHER}${ACCEPT_THE_NEW_ONE}set your relay there.`,
    },
    {
      seat: "acceptor",
      relay: "left-out",
      step:
        "Choose Change connection settings, then add your relay's host to " +
        `Allowed relays. ${START_TOGETHER}${ACCEPT_THE_NEW_ONE}set your ` +
        "relay there.",
    },
    {
      seat: "acceptor",
      relay: "turn",
      step:
        "Choose Change connection settings, then check your relay's address. " +
        "If it is right, ask your partner to use a relay too. Start again " +
        `when they do. ${ACCEPT_THE_NEW_ONE}set your relay there.`,
    },
    {
      seat: "acceptor",
      relay: "websocket",
      step:
        "Choose Change connection settings, then check the WebSocket relay " +
        "url. If it is right, add a TURN server or ask your partner to use a " +
        `relay too. Start again when they do. ${ACCEPT_THE_NEW_ONE}set your ` +
        "relay there.",
    },
  ])(
    "reads as expected for the $seat with relay $relay, this site's switched off $siteRelayOff, and agrees with the partner's",
    ({ seat, relay, siteRelayOff, step }) => {
      const cause = { kind: "no-direct-connection", relay } as const;
      expect(noDirectConnectionStep(cause, seat, siteRelayOff === true)).toBe(
        step,
      );
      const shown = `${failureCauseSentence(cause)} ${step}`;
      expect(shown.split(" ").length).toBeLessThanOrEqual(
        RELAY_ALERT_MAX_WORDS,
      );
      expect(
        relayStepFaults(seat === "inviter" ? "inviting" : "accepting", step),
      ).toEqual([]);
    },
  );

  test.each<{ fix: RelayFix; step: string }>([
    {
      fix: "site-relay-off",
      step:
        "On this exchange's page, turn on \"Use this site's relay server\" " +
        `under Connection settings, ${SAVE}${RUN_AND_ASK}`,
    },
    {
      fix: "none",
      step:
        'On this exchange\'s page, choose "Set a relay" under Connection ' +
        `settings, ${SAVE}${RUN_AND_ASK}`,
    },
    {
      fix: "left-out",
      step:
        "On this exchange's page, add your relay's host to Allowed relays, " +
        `save it, ${RUN_AND_ASK}`,
    },
    {
      fix: "turn",
      step:
        "On this exchange's page, check your relay's address under " +
        `Connection settings or set another, ${SAVE}${RUN_AND_ASK}`,
    },
    {
      fix: "websocket",
      step:
        "On this exchange's page, check the WebSocket relay url under " +
        `Connection settings or add a TURN server, ${SAVE}${RUN_AND_ASK}`,
    },
  ])("reads as expected for a saved exchange with $fix", ({ fix, step }) => {
    expect(savedRelayStep(fix)).toBe(step);
    const relay = fix === "site-relay-off" ? "none" : fix;
    const cause = { kind: "no-direct-connection", relay } as const;
    const shown = `${failureCauseSentence(cause)} ${step}`;
    expect(shown.split(" ").length).toBeLessThanOrEqual(RELAY_ALERT_MAX_WORDS);
  });

  test("a run that did not connect for a cause the browser cannot name takes the same step, after saying what may have happened", () => {
    for (const seat of ["inviter", "acceptor"] as const)
      expect(defaultRelayOffStep(seat)).toBe(
        "A network may have blocked a direct connection. " +
          noDirectConnectionStep(
            { kind: "no-direct-connection", relay: "none" },
            seat,
            true,
          ),
      );
  });
});

test("a set too large to send states the catalog's sentence, then the remedy", () => {
  const err = setOverLimitError({
    kind: "set-over-limit",
    stage: "in-round",
    limit: "set-maximum",
    valueCount: 16_777_217,
    limitValues: 16_777_216,
  });
  expect(webFailureMessage(err)).toBe(`${err.message} ${SPLIT}`);
});

test("the remedy goes before the cause chain, where the error composed it", () => {
  const err = setOverLimitError(
    { kind: "set-over-limit", stage: "after-terms", limit: "uncounted" },
    { cause: new RangeError("Map maximum size exceeded\u001b[2J") },
  );
  const [head, ...chain] = sanitizeErrorForDisplay(err).split("\ncaused by: ");
  expect(webFailureMessage(err)).toBe(
    [`${head} ${SPLIT}`, ...chain].join("\ncaused by: "),
  );
  expect(webFailureMessage(err)).not.toContain("\u001b");
});

test("a single-pass or matched-list refusal raised in this browser states the catalog's sentence, then the remedy", () => {
  const cause = {
    kind: "matches-over-limit",
    list: "resolved",
    matchCount: 5,
    limitMatches: 4,
  } as const;
  const err = markFailureCause(new Error(failureCauseSentence(cause)), cause);
  expect(webFailureMessage(err)).toBe(
    `${err.message} ${MATCHES_OVER_LIMIT_REMEDY}`,
  );
  const slots = {
    kind: "single-pass-over-limit",
    limit: "value-slots",
    local: { effectiveKeyCount: 1, recordCount: 2 },
    partner: { effectiveKeyCount: 1, recordCount: 9 },
    limitSlots: 3,
  } as const;
  expect(webRemedyForCause(slots)).toBe(
    "Ask your partner to reduce their record count or split their dataset.",
  );
  expect(webRemedyForCause({ ...slots, cascadeFits: true })).toBe(
    "Ask your partner to reduce their record count or split their dataset. " +
      "The two of you can also agree on new terms that try one key at " +
      "a time. That finds the same matches in more round trips, so it is " +
      "slower over a shared folder or SFTP.",
  );
  expect(
    webRemedyForCause({
      kind: "single-pass-over-limit",
      limit: "browser-dataset",
      recordCount: 9,
      linkageKeyCount: 2,
      cascadeFits: true,
    }),
  ).toContain(
    "agree on new terms that try one key at a time, if your partner's " +
      "file is not too large for that either.",
  );
});

test("a message write that was not confirmed takes no remedy from this map", () => {
  const cause = {
    kind: "message-write-unconfirmed",
    failure: "rename-unconfirmed",
  } as const;
  expect(webRemedyForCause(cause)).toBeUndefined();
  const err = markFailureCause(new Error(failureCauseSentence(cause)), cause);
  expect(webFailureMessage(err)).toBe(sanitizeErrorForDisplay(err));
});

test("a failure with no cause, or a cause this app states in its own copy, is rendered alone", () => {
  const plain = new Error("plain failure");
  expect(webFailureMessage(plain)).toBe(sanitizeErrorForDisplay(plain));
  const noShow = markFailureCause(new Error("no show"), {
    kind: "partner-never-arrived",
    channel: "webrtc",
  });
  expect(webRemedyForCause({ kind: "partner-never-arrived" })).toBeUndefined();
  expect(webFailureMessage(noShow)).toBe(sanitizeErrorForDisplay(noShow));
});

test("the coordination-server causes take the remedy this app can act on, and none for those a browser does not raise", () => {
  expect(
    webRemedyForCause({
      kind: "coordination-server-connection-failed",
      failure: "closed",
      waiting: true,
    }),
  ).toBe(COORDINATION_SERVER_CONNECTION_FAILED_REMEDY);
  expect(webRemedyForCause({ kind: "role-taken", at: "relay" })).toBe(
    "Close any other window running this exchange, and check with your " +
      "partner that one of you created the invitation and the other " +
      "accepted it, then run the exchange again.",
  );
  expect(
    webRemedyForCause({
      kind: "partner-left-before-start",
      at: "coordination-server",
    }),
  ).toBe(PARTNER_LEFT_BEFORE_START_REMEDY);
  expect(webRemedyForCause({ kind: "coordination-key-refused" })).toBe(
    "Whoever creates the invitation can change the Coordination server " +
      "under Connection settings and send a new invitation.",
  );
  expect(
    webRemedyForCause({
      kind: "coordination-certificate-unverified",
      check: "failed",
    }),
  ).toBeUndefined();
});

test("a connection to the coordination server that failed in this browser states the catalog's sentence and remedy, and offers a retry", () => {
  const cause = {
    kind: "coordination-server-connection-failed",
    failure: "no-confirmation",
    timedOutMs: 30_000,
  } as const;
  const error = markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
  const failure = failureFor("exchange", error, {
    seat: "acceptor",
    channel: "webrtc",
  });
  expect(failure).toMatchObject({
    title: "The connection to the coordination server failed",
    message:
      "The coordination server did not accept this side within 30 seconds. " +
      COORDINATION_SERVER_CONNECTION_FAILED_REMEDY,
    retry: "offered",
  });
  expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
});

test.each([
  [
    "inviter",
    "The connection to your partner closed before the exchange finished. " +
      "Ask them to choose Try again on their page, or to open your " +
      "invitation again, then choose Try again here.",
  ],
  [
    "acceptor",
    "The connection to your partner closed before the exchange finished. " +
      "Ask them to choose Try again on their page or to send you a new " +
      "invitation, then choose Try again here.",
  ],
] as const)(
  "a connection that closed mid-run tells the %s how both sides connect again, with no report",
  (seat, message) => {
    for (const closed of [
      partnerConnectionClosedError(),
      partnerConnectionClosedError("closed before a message could be sent"),
    ])
      for (const error of [
        closed,
        new ConnectionError("receive failed", "transport", { cause: closed }),
      ]) {
        const failure = failureFor("exchange", error, {
          seat,
          channel: "webrtc",
        });
        expect(failure).toMatchObject({
          category: "exchange",
          title: "The connection to your partner closed",
          message,
          retry: "offered",
        });
        expect(failure.reportedCause).toBeUndefined();
      }
  },
);

test.each<[FailureCause, string, string]>([
  [
    { kind: "relay-key-refused", state: "other-key" },
    "The WebSocket relay refused this exchange's key",
    "Check that both of you use the current invitation, then run the " +
      "exchange again.",
  ],
  [
    { kind: "relay-proof-expired" },
    "The WebSocket relay refused this side's proof",
    "Correct this device's clock, then run the exchange again.",
  ],
  [
    { kind: "relay-connection-failed", failure: "partner-dropped" },
    "The connection to the WebSocket relay failed",
    "Ask your partner to check their run, then run the exchange again.",
  ],
  ...(["refused-message", "unexpected-message"] as const).flatMap(
    (failure): Array<[FailureCause, string, string]> => [
      [
        { kind: "relay-connection-failed", relaySource: "own", failure },
        "The connection to the WebSocket relay failed",
        "Ask whoever runs the relay if the WebSocket relay url under " +
          "Connection settings is right, then run the exchange again.",
      ],
      [
        { kind: "relay-connection-failed", relaySource: "invitation", failure },
        "The connection to the WebSocket relay failed",
        "The relay came from your partner's invitation. Ask them to check it " +
          "or to send a new invitation.",
      ],
      [
        { kind: "relay-connection-failed", failure },
        "The connection to the WebSocket relay failed",
        "Run the exchange again; if it fails the same way, ask whoever runs " +
          "this site to check its relay.",
      ],
    ],
  ),
  ...(["no-connection", "lost"] as const).map(
    (failure): [FailureCause, string, string] => [
      {
        kind: "relay-connection-failed",
        relaySource: "invitation",
        ...(failure === "lost" ? { failure, closeCode: 1006 } : { failure }),
      },
      "The connection to the WebSocket relay failed",
      "Check that this device can reach the WebSocket relay, then run the " +
        "exchange again; if it keeps failing, ask your partner to check the " +
        "relay.",
    ],
  ),
  ...(["no-connection", "lost"] as const).map(
    (failure): [FailureCause, string, string] => [
      {
        kind: "relay-connection-failed",
        ...(failure === "lost" ? { failure, closeCode: 1006 } : { failure }),
      },
      "The connection to the WebSocket relay failed",
      "Check that this device can reach the WebSocket relay, then run the " +
        "exchange again; if it keeps failing, ask whoever runs this site to " +
        "check its relay.",
    ],
  ),
  [
    { kind: "relay-connection-failed", failure: "proof-not-checked" },
    "The connection to the WebSocket relay failed",
    "Run the exchange again; if it fails the same way, ask whoever runs " +
      "this site to check its relay.",
  ],
])(
  "a WebSocket relay failure in this browser (%j) states the catalog's sentence and this app's remedy, and offers a retry",
  (cause, title, remedy) => {
    const error = markFailureCause(
      new ConnectionError(failureCauseSentence(cause), "transport"),
      cause,
    );
    expect(webRemedyForCause(cause)).toBe(remedy);
    for (const seat of ["inviter", "acceptor"] as const) {
      const failure = failureFor("exchange", error, {
        seat,
        channel: "webrtc",
      });
      expect(failure).toMatchObject({
        title,
        message: `${failureCauseSentence(cause)} ${remedy}`,
        retry: "offered",
      });
      expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
    }
  },
);

test("a relay key the registrar does not hold names the exchange's page, or a retry where one can confirm it", () => {
  const kind = "relay-key-not-registered";
  for (const failure of ["other-key", "key-not-kept"] as const)
    expect(webRemedyForCause({ kind, failure })).toBe(
      "Until the registrar holds this exchange's current key, the relay " +
        "refuses this exchange's runs; enroll the exchange again with the " +
        "relay-owner token under Relay registration on this exchange's " +
        "page, ticking Replace the key the relay holds for this exchange.",
    );
  expect(webRemedyForCause({ kind, failure: "request-refused" })).toContain(
    "Check the registrar address and exchange id under Relay registration",
  );
  expect(webRemedyForCause({ kind, failure: "not-confirmed" })).toBe(
    "Run the exchange again once the registrar answers.",
  );
  expect(
    webRemedyForCause({ kind, failure: "not-confirmed", nextRunRetries: true }),
  ).toContain("The next run retries the registration before it connects");
});

test("a relay the partner's invitation named that holds no key asks the partner to enroll it", () => {
  const notEnrolled = {
    kind: "relay-key-refused",
    state: "not-enrolled",
  } as const;
  expect(webRemedyForCause({ ...notEnrolled, relaySource: "invitation" })).toBe(
    "Ask your partner to enroll the exchange at the registrar of the relay " +
      "their invitation names, or to send a new invitation, then run the " +
      "exchange again.",
  );
  expect(webRemedyForCause({ ...notEnrolled, relaySource: "own" })).toBe(
    webRemedyForCause(notEnrolled),
  );
});

test("a relay key refused after a cut rotation names no step that replaces or removes the key", () => {
  const remedy = webRemedyForCause({
    kind: "relay-key-refused",
    state: "other-key-after-rotation",
  });
  expect(remedy).toContain("Leave the relay's key in place.");
  expect(remedy).not.toMatch(/replace|enroll|delete|remove/i);
  expect(remedy).not.toMatch(/\bsince\b|\bstill\b/);
});

// The file-sync cause an SFTP run meets takes this app's no-show copy, whose
// step is Keep waiting on the same invitation. The partner may be a command
// line with no page, so neither side's copy names one.
test.each(["inviter", "acceptor"] as const)(
  "a partner that never arrived on the SFTP %s's run is stated as a no-show, with Keep waiting",
  (seat) => {
    const cause = {
      kind: "partner-never-arrived",
      channel: "sftp",
      waitedMs: 60 * 60 * 1000,
    } as const;
    const error = markFailureCause(
      new Error(failureCauseSentence(cause)),
      cause,
    );
    const failure = failureFor("exchange", error, { seat });
    expect(failure.title).toBe("Your partner did not connect");
    expect(failure.message).toContain("so this page stopped waiting");
    expect(failure.partnerNoShow).toBe(true);
    expect(failure.retry).toBe("offered");
    expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
  },
);

test.each(["inviter", "acceptor"] as const)(
  "a partner that did not answer at the WebSocket relay is stated so on the %s's page, with Keep waiting",
  (seat) => {
    const failure = failureFor("exchange", relayUnansweredError(), { seat });
    expect(failure.title).toBe("Your partner did not answer");
    expect(failure.message).toContain(
      "Your partner did not answer at the WebSocket relay by ",
    );
    expect(failure.message).toContain("None of your data was sent.");
    expect(failure.message).not.toContain("coordination server");
    expect(failure.partnerNoShow).toBe(true);
    expect(failure.retry).toBe("offered");
  },
);

// The overflow the browser's own inbound queue raises, bare and behind the
// transport wrap the message bridge adds.
async function unreadMessagesOverflows(): Promise<Array<Error>> {
  const [sender, receiver] = createMessagePipe({ byteCapacity: 10 });
  for (let frame = 0; frame < 3; frame++) await sender.send(new Uint8Array(4));
  await receiver.receive();
  await receiver.receive();
  const bare = (await receiver.receive().catch((e: unknown) => e)) as Error;
  return [
    bare,
    new ConnectionError("receive failed", "transport", { cause: bare }),
  ];
}

test.each(["inviter", "acceptor"] as const)(
  "messages past the inbound queue's bound on the %s seat state the catalog's sentence and remedy, and offer a retry",
  async (seat) => {
    for (const error of await unreadMessagesOverflows()) {
      const failure = failureFor("exchange", error, {
        seat,
        channel: "webrtc",
      });
      expect(failure.title).toBe(
        "This device could not keep up with your partner",
      );
      expect(failure.message).toBe(
        "Messages from your partner arrived faster than this device read " +
          "them, and the unread messages went over the limit of 10 bytes. " +
          UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
      );
      expect(failure.retry).toBe("offered");
    }
  },
);

test.each(["inviter", "acceptor"] as const)(
  "a partner's channel refused as unreliable on the %s seat states the catalog's sentence and remedy, and offers no retry",
  (seat) => {
    const cause = { kind: "partner-channel-not-reliable" } as const;
    const refusal = markFailureCause(
      new ConnectionError(failureCauseSentence(cause), "protocol"),
      cause,
    );
    for (const error of [
      refusal,
      new ConnectionError("receive failed", "transport", { cause: refusal }),
    ]) {
      const failure = failureFor("exchange", error, {
        seat,
        channel: "webrtc",
      });
      expect(failure.category).toBe("config");
      expect(failure.title).toBe("Your partner's data channel was refused");
      expect(failure.message).toBe(
        "Your partner opened a data channel that can lose or reorder " +
          "messages, so this run refused it before anything was sent. " +
          PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
      );
      expect(failure.retry).toBe("withheld");
    }
    expect(webRemedyForCause(cause)).toBe(PARTNER_CHANNEL_NOT_RELIABLE_REMEDY);
  },
);

test("the SFTP host-key, server and file causes take the remedy this app can act on, and none for those a browser does not raise", () => {
  expect(webRemedyForCause({ kind: "sftp-host-key-not-pinned" })).toBe(
    "Open the exchange, run it once, and trust the server's fingerprint when asked.",
  );
  expect(webRemedyForCause({ kind: "sftp-host-key-not-trusted" })).toBe(
    "Ask the server's administrator for its fingerprint, then run again, " +
      "and trust the one shown only if it is the same.",
  );
  expect(webRemedyForCause({ kind: "sftp-lock-file-not-created" })).toBe(
    SFTP_LOCK_FILE_NOT_CREATED_REMEDY,
  );
  expect(
    webRemedyForCause({
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: false,
    }),
  ).toBe(
    "Your partner may use two folders while you use one. Ask them to use the " +
      "one folder the invitation names and not keep the files, then try " +
      "again. If you made the invitation, you can instead make a new one with " +
      'Use separate folders, or with "Keep every exchange file" on.',
  );
  // An invitation made in this app does not set the lockless rendezvous.
  expect(
    webRemedyForCause({
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    }),
  ).toBe(
    "Ask your partner to run the exchange with Alcove's default file " +
      "handling, then try again, or run it with the Alcove command-line " +
      "tool instead.",
  );
  for (const cause of [
    { kind: "sftp-host-key-not-read" },
    { kind: "partner-not-verified" },
    { kind: "sftp-server-not-ssh", answer: "closed-unanswered" },
    { kind: "sftp-key-exchange-unsupported", missing: ["X25519"] },
    { kind: "exchange-file-not-regular", path: "/exchange/hello.json" },
    { kind: "result-not-delivered", failure: "stalled", timedOutMs: 60_000 },
    { kind: "result-not-delivered", failure: "write-failed" },
    { kind: "result-file-not-written", path: "/work/results" },
    { kind: "terms-change-not-taken", reason: "unattended" },
    {
      kind: "terms-change-not-taken",
      reason: "would-not-load",
      invalidTerm: "linkage_terms",
    },
    { kind: "payload-columns-declined", configuration: "none" },
    { kind: "payload-columns-not-recorded" },
    { kind: "inactivity-limit-reached", wait: "message", waitedMs: 3_600_000 },
    {
      kind: "memory-shortfall",
      check: "partner-message",
      messageBytes: 52_428_800,
      needBytes: 3_000_000_000,
      availableBytes: 1_000_000_000,
    },
    {
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn" }],
    },
  ] as const)
    expect(webRemedyForCause(cause)).toBeUndefined();
});

test("a refused connection names the SFTP relay's address as the refused one", () => {
  expect(webRemedyForCause({ kind: "sftp-connections-refused" })).toBe(
    `${SFTP_CONNECTIONS_REFUSED_REMEDY} The refused address is the SFTP ` +
      "relay's, which this page connects through.",
  );
});

test.each([
  ["the connect", new BrowserSshConnectionsRefusedError()],
  [
    "the first read of the host key",
    new Error("could not read the server's host key: refused", {
      cause: new BrowserSshConnectionsRefusedError(),
    }),
  ],
])(
  "a refused connection met in %s is titled as that, with a retry",
  (_name, error) => {
    for (const seat of ["inviter", "acceptor"] as const) {
      const failure = failureFor("exchange", error, { seat, channel: "sftp" });
      expect(failure).toMatchObject({
        category: "exchange",
        title: "The SFTP server is refusing connections",
        message:
          `${failureCauseSentence({ kind: "sftp-connections-refused" })} ` +
          webRemedyForCause({ kind: "sftp-connections-refused" }),
        retry: "offered",
      });
      expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
    }
  },
);

test("a last message the partner did not confirm says this side's results are complete and asks to check with the partner", () => {
  for (const ending of ["wait-expired", "link-lost"] as const)
    expect(
      webRemedyForCause({ kind: "final-message-unconfirmed", ending }),
    ).toBe(
      "Your own results are complete. Check with your partner that their " +
        "exchange finished before either of you relies on their copy.",
    );
});

test.each([
  [
    "handshake",
    "The SFTP server did not complete the connection within 30 seconds, so " +
      "no SFTP session was established. Check that the server and its SFTP " +
      "relay are running, then run the exchange again.",
  ],
  [
    "sftp-start",
    "The SFTP server accepted this connection's key and then did not start " +
      "SFTP within 30 seconds, so no SFTP session was established. Check " +
      "that the account may use SFTP on that server, then run the exchange " +
      "again.",
  ],
] as const)(
  "an SFTP connect that timed out at %s in this browser states the catalog's sentence and this app's remedy, and offers a retry",
  (phase, message) => {
    const error = new BrowserSftpConnectTimeoutError(phase, 30_000);
    for (const seat of ["inviter", "acceptor"] as const) {
      const failure = failureFor("exchange", error, { seat, channel: "sftp" });
      expect(failure).toMatchObject({
        title: "The SFTP server did not answer in time",
        message,
        retry: "offered",
      });
      expect(failure.message).not.toContain(TEMPORARY_CONNECTION_PROBLEM);
    }
  },
);

test("a lock file the SFTP server could not create in this browser states the catalog's sentence and remedy, and offers a retry", () => {
  const cause = { kind: "sftp-lock-file-not-created" } as const;
  const error = markFailureCause(new Error(failureCauseSentence(cause)), cause);
  for (const seat of ["inviter", "acceptor"] as const) {
    const failure = failureFor("exchange", error, { seat, channel: "sftp" });
    expect(failure).toMatchObject({
      title: "The SFTP server could not create the lock file",
      message:
        "The SFTP server could not create the lock file, and no file is " +
        "there, so the server failed rather than your partner taking the " +
        `lock first. ${SFTP_LOCK_FILE_NOT_CREATED_REMEDY}`,
      retry: "offered",
    });
  }
});
