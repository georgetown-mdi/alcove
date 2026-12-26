import { describe, expect, test } from "vitest";

import {
  ConnectionError,
  InternalConsistencyError,
  LinkageTermsUnsatisfiableError,
  OperatorConfigError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";
import { buildOutputTable } from "@alcove/core/payloadExchange";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { markFailureCause } from "@alcove/failure-causes/failureCause";
import { prepareForExchange } from "@alcove/core/exchange";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ACCEPTOR_DEFAULT_RELAY_OFF_REMEDY,
  INVITER_DEFAULT_RELAY_OFF_REMEDY,
} from "@psi/transport/defaultRelaySwitch";
import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  MOUNTED_KEY_FILE_ABSENT_REFUSAL,
  MOUNTED_KEY_FILE_INVALID_REFUSAL,
  MOUNTED_KEY_FILE_NEWER_REFUSAL,
  MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL,
  OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL,
  SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
  SFTP_SERVER_CHANGED_REFUSAL,
  SFTP_URL_DIRECTORY_REFUSAL,
  WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
  WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@alcove/console-job-api/jobCreateRefusal";
import {
  JobApiRequestError,
  RelayedSelfExplainingError,
  RelayedTerminalError,
} from "@psi/jobClient/serverJobExchangeDriver";
import {
  WEBRTC_ENDPOINT_HOST_REFUSED,
  WEBRTC_ENDPOINT_PATH_REFUSED,
  dialAsAcceptor,
} from "@psi/transport/rendezvous";
import { failureFor, jobCreateRefusalFailure } from "@exchange/runFailure";
import {
  recordRelaysLeftOut,
  withPeerRelaysLeftOut,
} from "@psi/transport/iceGathering";
import { AcceptedSignalingServerUnsetError } from "@psi/jobClient/signalingServerClient";
import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { NO_DIRECT_CONNECTION_TITLE } from "@exchange/webFailureRemedy";
import { keptWorkingFolderFilesSteps } from "@console/consoleInvitationModel";

import type { CSVRow } from "@alcove/csv/file";
import type { JobInputSource } from "@psi/jobClient/serverJobExchangeDriver";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

const WORK_FILE: JobInputSource = {
  kind: "workFile",
  name: "clients.csv",
};

// The single-pass ceiling refusal as core raises it for a browser party: enough
// declared linkage keys and records that their product crosses the per-party
// value-slot budget, BROWSER_PSI_SET_MAX_ELEMENTS. The fixture is sized past it
// rather than derived from it -- a raised ceiling stops the refusal firing and
// fails below rather than passing quietly.
const CEILING_KEY_COUNT = 30;
const CEILING_ROW_COUNT = 279_621;

const ceilingRefusal = (): unknown => {
  const terms: LinkageTerms = {
    version: "1.0.0",
    identity: "Tester",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "single-pass",
    output: { expectsOutput: true, shareWithPartner: true },
    deduplicate: false,
    linkageFields: [
      { name: "first_name", type: "first_name" },
      { name: "last_name", type: "last_name" },
    ],
    linkageKeys: Array.from({ length: CEILING_KEY_COUNT }, (_, index) => ({
      name: `FN_LN_${index}`,
      elements: [{ field: "first_name" }, { field: "last_name" }],
    })),
  };
  const metadata: Metadata = [
    {
      name: "first_name",
      type: "first_name",
      role: "linkage",
      isPayload: false,
    },
    { name: "last_name", type: "last_name", role: "linkage", isPayload: false },
  ];
  const rows = new Array<CSVRow>(CEILING_ROW_COUNT).fill({
    first_name: "Alice",
    last_name: "Smith",
  });
  try {
    prepareForExchange(
      { linkageTerms: terms, metadata },
      "Tester",
      rows,
      ["first_name", "last_name"],
      undefined,
      undefined,
      BROWSER_PSI_SET_MAX_ELEMENTS,
    );
  } catch (err) {
    return err;
  }
  throw new Error(
    "expected the single-pass ceiling refusal, got a prepared exchange",
  );
};

/** Core's refusal of a partner payload with no row for a matched record. */
const unusablePartnerDataRefusal = (): unknown => {
  try {
    buildOutputTable([[0], [4]], [{ id: "1" }], [], {
      columns: ["note"],
      rowIndices: [],
      rows: [],
    });
  } catch (err) {
    return err;
  }
  throw new Error("expected a refusal of the partner payload, got a table");
};

describe("failureFor", () => {
  test("each category has its alert title", () => {
    expect(failureFor("output", new Error("x")).title).toBe(
      "Results unavailable",
    );
    expect(failureFor("config", new Error("x")).title).toBe(
      "Could not prepare the exchange",
    );
    expect(failureFor("security", new Error("x")).title).toBe(
      "Could not verify your partner",
    );
    expect(failureFor("exchange", new Error("x")).title).toBe(
      "Exchange failed",
    );
  });

  test("a marked security error shows its own recovery guidance", () => {
    const failure = failureFor(
      "security",
      markStatesItsOwnNextStep(
        new Error(
          "shared secret expired at 2026-07-08T19:32:00.000Z; obtain a new invitation",
        ),
      ),
    );
    expect(failure.category).toBe("security");
    expect(failure.title).toBe("This invitation can no longer be used");
    expect(failure.message).toContain("expired at 2026-07-08T19:32:00.000Z");
  });

  test("a relayed refusal that explains itself shows its own cause", () => {
    // The partner certificate that does not match the pin is the case this
    // exists for. The fixed copy below describes a failed check of the
    // invitation's secret and sends the operator to re-invite, which pins
    // nothing new and refuses identically -- so a refusal whose own message
    // names the cause and the step displaces it.
    const failure = failureFor(
      "security",
      new RelayedSelfExplainingError(
        "the partner's signing certificate is not the one pinned in " +
          "signing.partner_fingerprint, so this run cannot finish",
      ),
    );
    expect(failure.category).toBe("security");
    expect(failure.title).toBe("The exchange stopped on a trust check");
    expect(failure.message).toContain("is not the one pinned in");
    // Not the invitation-expiry title, whose copy would misname a certificate
    // refusal even though the mark it reads is the same one.
    expect(failure.title).not.toBe("This invitation can no longer be used");
  });

  test("a relayed failure making no such claim keeps the fixed copy", () => {
    // The marker is an assurance, never a denial: a relayed terminal without it
    // is a failure the CLI said nothing about, and takes the same copy an
    // unmarked browser-raised one does.
    const failure = failureFor(
      "security",
      new RelayedTerminalError("kex transcript diverged"),
    );
    expect(failure.title).toBe("Could not verify your partner");
    expect(failure.message).not.toContain("kex transcript diverged");
  });

  test("an unmarked security error keeps the fixed non-oracular copy", () => {
    const failure = failureFor(
      "security",
      new Error("kex transcript diverged"),
    );
    expect(failure.title).toBe("Could not verify your partner");
    expect(failure.message).not.toContain("kex transcript diverged");
    expect(failure.message).toContain("start over with a fresh invitation");
    // Withheld outright rather than moved to the reported-cause block: the kex
    // failure's message is non-oracular by design, which a block attributing it
    // to the exchange would publish just as well as the sentence would.
    expect(failure.reportedCause).toBeUndefined();
  });

  test("the output message forbids the re-run and states its own write", () => {
    // The exchange itself completed, so the alert withholds every run-again
    // control -- and says why, rather than leaving the operator to look for the
    // control somewhere else. The build that failed is this browser's own, so
    // its account finishes those sentences: a block would attribute this
    // application's own words to an exchange that reported nothing.
    const failure = failureFor("output", new Error("blob quota exceeded"));
    expect(failure.message).toContain("do not run this exchange again");
    expect(failure.message).toContain("already happened");
    expect(failure.message).toContain(
      "a local write failed: blob quota exceeded",
    );
    expect(failure.reportedCause).toBeUndefined();
  });

  test("the console's report of a lost write stands on the block", () => {
    // A relayed terminal holds the chain the job client rebuilt from the
    // console's own report of a write this browser did not make, so it stands
    // beside the do-not-repeat sentences under the exchange's label instead of
    // running on from them in one voice, and keeps its links.
    const failure = failureFor(
      "output",
      new RelayedTerminalError(
        "the results file could not be written\ncaused by: EACCES",
      ),
    );
    expect(failure.message).toContain("a local write failed.");
    expect(failure.message).not.toContain("EACCES");
    expect(failure.reportedCause).toBe(
      "the results file could not be written\ncaused by: EACCES",
    );
  });

  test("a completed exchange whose partner's data is unusable is no failed write", () => {
    const nextStep =
      "The exchange completed, but your partner's data could not be used, so " +
      "there is no result. Contact your partner before running again: a new " +
      "run sends your records again.";
    const error = new RelayedTerminalError(
      "the partner's payload names a column its terms do not",
    );
    error.exitCode = PARTNER_REFUSED_EXIT_CODE;
    error.nextStep = nextStep;
    expect(failureFor("output", error)).toStrictEqual({
      category: "output",
      title: "Your partner's data could not be used",
      message: nextStep,
      reportedCause: "the partner's payload names a column its terms do not",
      retry: "withheld",
    });
    error.nextStep = undefined;
    expect(failureFor("output", error).message).toBe(
      "the partner's payload names a column its terms do not",
    );
  });

  test("this browser's own refusal of the partner's data is no failed write", () => {
    const failure = failureFor("output", unusablePartnerDataRefusal());
    expect(failure).toStrictEqual({
      category: "output",
      title: "Your partner's data could not be used",
      message:
        "The exchange completed, but your partner's data could not be used, " +
        "so there is no result. Do not run this exchange again until you and " +
        "your partner have found the cause: a new run sends your records again.",
      reportedCause:
        "partner payload is missing rows for association table indices: 4 " +
        "(1 missing)",
      retry: "withheld",
    });
  });

  test("the output message states a rejection of either shape", () => {
    // The copy accounts for nothing beyond a local write, so whatever the build
    // rejected with is the operator's whole account of which write and why. A
    // value thrown bare reads in its own text, an `Error` as its chain, and
    // both are escaped at this boundary like any other operator-facing text.
    expect(
      failureFor("output", "the directory handle went away").message,
    ).toContain("a local write failed: the directory handle went away");
    const hostile = "\u001b[2Jthe directory handle went away";
    expect(failureFor("output", hostile).message).toContain(
      `a local write failed: ${sanitizeForDisplay(hostile)}`,
    );
  });

  test("an output failure with nothing to report ends the sentence", () => {
    // Neither source leaves the operator a promise with nothing behind it: an
    // empty block under a label promising an account is worse than no block,
    // and so is a sentence that opens on a cause and stops.
    const built = failureFor("output", new Error("   "));
    expect(built.message).toContain("a local write failed.");
    expect(built.reportedCause).toBeUndefined();
    expect(failureFor("output", "  ").message).toContain(
      "a local write failed.",
    );
    const relayed = failureFor("output", new RelayedTerminalError("  "));
    expect(relayed.message).toContain("a local write failed.");
    expect(relayed.reportedCause).toBeUndefined();
  });

  test("the exchange message makes no on-device data claim", () => {
    expect(failureFor("exchange", new Error("ICE failed")).message).toBe(
      "The exchange could not be completed - usually a temporary " +
        "connection problem rather than an issue with your data.",
    );
  });

  describe("a connection that did not open with this site's relay switched off", () => {
    const negotiationFailure = (defaultRelayOff: boolean, type = "webrtc") => {
      const peer = {};
      recordRelaysLeftOut(peer, [], defaultRelayOff);
      return withPeerRelaysLeftOut(
        peer,
        Object.assign(new Error("Negotiation of connection failed."), { type }),
      );
    };
    const generic =
      "The exchange could not be completed - usually a temporary " +
      "connection problem rather than an issue with your data.";

    test("the inviter's alert names the exchange's switch in its own message, once, and not in the report", () => {
      const failure = failureFor("exchange", negotiationFailure(true), {
        channel: "browser",
        seat: "inviter",
      });
      expect(failure.message).toBe(
        `${generic} ${INVITER_DEFAULT_RELAY_OFF_REMEDY}`,
      );
      expect(failure.reportedCause).toBe("Negotiation of connection failed.");
      expect(failure.retry).toBe("offered");
      expect(failure.freshInvitationBesideRetry).toBe(true);
    });

    test("the acceptor's alert names the switch beside its retry, where it shows it", () => {
      const failure = failureFor("exchange", negotiationFailure(true), {
        channel: "browser",
        seat: "acceptor",
      });
      expect(failure.message).toBe(generic);
      expect(failure.retryStep).toBe(ACCEPTOR_DEFAULT_RELAY_OFF_REMEDY);
      expect(failure.offersDefaultRelay).toBe(true);
      expect(failure.reportedCause).toBe("Negotiation of connection failed.");
      expect(failure.retry).toBe("offered");
      expect(failure.freshInvitationBesideRetry).toBeUndefined();
    });

    const noPath = (turnRelay: boolean, defaultRelayOff: boolean) => {
      const peer = {};
      recordRelaysLeftOut(peer, [], defaultRelayOff);
      return markFailureCause(
        withPeerRelaysLeftOut(
          peer,
          Object.assign(new Error("Negotiation of connection failed."), {
            type: "webrtc",
          }),
        ),
        { kind: "no-direct-connection", turnRelay },
      );
    };
    const partnerStep =
      'in the web app, they turn on "Use this site\'s relay server" under ' +
      "Connection settings; on the command line, they set connection.turn.";
    const bothOnline =
      "You and your partner were both online, but your networks did not let " +
      "you connect directly";
    const roundIt =
      "A relay usually gets round this, and a relay on one side is often " +
      "enough.";
    const newInvitation =
      " A partner who just invited you from the web app then sends you a new " +
      "invitation.";

    test.each([
      [
        true,
        'choose Start over with a fresh invitation, turn on "Use this ' +
          "site's relay server\" under Connection settings, and send your " +
          "partner the new invitation.",
      ],
      [
        false,
        'choose Start over with a fresh invitation, choose "Set a relay" ' +
          "under Connection settings, and send your partner the new " +
          "invitation.",
      ],
    ])(
      "an inviter whose networks let no direct connection open reads both sides' way to a relay, with this site's switched off %s",
      (switchedOff, ownStep) => {
        const failure = failureFor("exchange", noPath(false, switchedOff), {
          channel: "browser",
          seat: "inviter",
        });
        expect(failure.title).toBe(NO_DIRECT_CONNECTION_TITLE);
        expect(failure.message).toBe(
          `${bothOnline}. ${roundIt} On your side, ${ownStep} On your ` +
            `partner's side: ${partnerStep}`,
        );
        expect(failure.retryStep).toBe(
          "If only your partner turns on a relay, they can use the same " +
            "invitation: choose Try again and keep this page open.",
        );
        expect(failure.reportedCause).toBe("Negotiation of connection failed.");
        expect(failure.retry).toBe("offered");
        expect(failure.freshInvitationBesideRetry).toBe(true);
        expect(failure.offersDefaultRelay).toBeUndefined();
        expect(failure.offersConnectionSettings).toBeUndefined();
      },
    );

    test.each([
      [
        true,
        'On your side, turn on "Use this site\'s relay server" here, ask ' +
          "your partner to start their side again, then choose Try again.",
      ],
      [
        false,
        "On your side, choose Change connection settings, then " +
          '"Set a relay". Ask your partner to start their side again when ' +
          "you start yours.",
      ],
    ])(
      "an acceptor's own step stands beside its retry with the control it names, with this site's switched off %s",
      (switchedOff, ownStep) => {
        const failure = failureFor("exchange", noPath(false, switchedOff), {
          channel: "browser",
          seat: "acceptor",
        });
        expect(failure.title).toBe(NO_DIRECT_CONNECTION_TITLE);
        expect(failure.message).toBe(
          `${bothOnline}. ${roundIt} On your partner's side: ${partnerStep}` +
            newInvitation,
        );
        expect(failure.retryStep).toBe(ownStep);
        expect(failure.reportedCause).toBe("Negotiation of connection failed.");
        expect(failure.retry).toBe("offered");
        expect(failure.offersDefaultRelay).toBe(switchedOff || undefined);
        expect(failure.offersConnectionSettings).toBe(
          !switchedOff || undefined,
        );
      },
    );

    test("a run whose own relay opened no connection asks for the partner's", () => {
      const failure = failureFor("exchange", noPath(true, false), {
        channel: "browser",
        seat: "acceptor",
      });
      expect(failure.message).toBe(
        `${bothOnline}, and no connection opened through this side's relay ` +
          `either. Ask your partner to use a relay too: ${partnerStep}` +
          `${newInvitation} Then try again.`,
      );
      expect(failure.freshInvitationBesideRetry).toBeUndefined();
    });

    test("each remedy points at the exchange's Connection settings", () => {
      expect(INVITER_DEFAULT_RELAY_OFF_REMEDY).toBe(
        "This exchange does not use this site's relay server. If a network " +
          "blocks direct connections, choose Start over with a fresh " +
          "invitation, turn it on under Connection settings, and send your " +
          "partner the new invitation.",
      );
      expect(ACCEPTOR_DEFAULT_RELAY_OFF_REMEDY).toBe(
        "This exchange does not use this site's relay server. If a network " +
          "blocks direct connections, turn it on here, ask your partner to " +
          "start their side again, then choose Try again.",
      );
    });

    test("a run that listed the relay, or a coordination-server failure, keeps the plain message", () => {
      for (const error of [
        negotiationFailure(false),
        negotiationFailure(true, "server-error"),
      ])
        expect(
          failureFor("exchange", error, { channel: "browser" }).message,
        ).toBe(generic);
    });
  });

  test("the exchange failure reports its cause outside the fixed copy", () => {
    // The operator of an unattended run gets the cause chain to act on, and it
    // arrives as the exchange's report rather than as this application's
    // guidance: the fixed copy holds none of it, and the chain keeps its links.
    const failure = failureFor(
      "exchange",
      new RelayedTerminalError(
        "the partner closed the connection\ncaused by: read ECONNRESET",
      ),
    );
    expect(failure.title).toBe("Exchange failed");
    expect(failure.message).not.toContain("ECONNRESET");
    expect(failure.reportedCause).toBe(
      "the partner closed the connection\ncaused by: read ECONNRESET",
    );
  });

  describe("a relayed exchange failure that states its own next step", () => {
    // The internal fault's report-it step is the CLI's fixed line; the
    // reply-cap fault states that step in its own message instead. Either way
    // the relayed text is the account, and transport copy advising a retry
    // would contradict it.
    const internalFault =
      "round resolution disagreed with the planned round count\n" +
      "This is a fault in Alcove itself: report it with this message; " +
      "retrying will not help.";
    const replyCapFault =
      "inviter: single-pass built a reply of 9000 byte(s), above the 8000 " +
      "byte(s) both parties derive from their declared sizes. The exchange " +
      "cannot proceed; report it with this message.";

    test.each([
      ["an internal fault", "browser", internalFault],
      ["an internal fault", "filedrop", internalFault],
      ["the reply-cap fault", "sftp", replyCapFault],
      ["the reply-cap fault", "filedrop", replyCapFault],
    ] as const)(
      "%s over %s shows its report and no retry advice",
      (_, channel, text) => {
        const failure = failureFor(
          "exchange",
          new RelayedSelfExplainingError(text),
          { channel },
        );
        expect(failure.category).toBe("exchange");
        expect(failure.title).toBe("Exchange failed");
        expect(failure.message).not.toMatch(/try again/i);
        expect(failure.message).not.toContain("temporary");
        expect(failure.message).toContain("what to do next");
        // Printable text, so the report shows as sent, its line break kept.
        expect(failure.reportedCause).toBe(text);
      },
    );

    test("the reply-cap fault raised in this browser shows its report", () => {
      const raised = markStatesItsOwnNextStep(
        new InternalConsistencyError(replyCapFault),
      );
      const failure = failureFor("exchange", raised, { channel: "browser" });
      expect(failure.title).toBe("Exchange failed");
      expect(failure.message).not.toMatch(/try again/i);
      expect(failure.message).not.toContain("temporary");
      expect(failure.message).toContain("what to do next");
      expect(failure.reportedCause).toContain(
        sanitizeForDisplay(replyCapFault),
      );
    });

    test("its report reaches the block escaped", () => {
      const hostile = "\u001b[2J\u202ereport it with this message";
      const failure = failureFor(
        "exchange",
        new RelayedSelfExplainingError(hostile),
      );
      expect(failure.reportedCause).toBe(sanitizeForDisplay(hostile));
      expect(failure.reportedCause).not.toContain("\u001b");
      expect(failure.reportedCause).not.toContain("\u202e");
    });

    test("an empty report gets no block and no pointer to one", () => {
      const failure = failureFor(
        "exchange",
        new RelayedSelfExplainingError(""),
      );
      expect(failure.reportedCause).toBeUndefined();
      expect(failure.message).toBe("The exchange stopped.");
    });

    test("a relayed failure without the marker keeps the transport copy", () => {
      const failure = failureFor(
        "exchange",
        new RelayedTerminalError(internalFault),
      );
      expect(failure.message).toContain("temporary connection problem");
    });

    test("an unmarked plain error keeps the fixed copy and the retry affordance", () => {
      // Neither a relayed terminal nor a marked recovery hint: this is the
      // generic transport/exchange case, and the retry control in the
      // sections is gated on its category, so both channels this browser
      // runs must land here and not on the report-only arm above.
      const untagged = new Error("the browser lost the socket");

      const onDefault = failureFor("exchange", untagged);
      expect(onDefault.category).toBe("exchange");
      expect(onDefault.message).toBe(
        "The exchange could not be completed - usually a temporary " +
          "connection problem rather than an issue with your data.",
      );
      expect(onDefault.reportedCause).toBe(
        sanitizeForDisplay("the browser lost the socket"),
      );

      const onFiledrop = failureFor("exchange", untagged, {
        channel: "filedrop",
      });
      expect(onFiledrop.category).toBe("exchange");
      expect(onFiledrop.message).toContain("shared folder");
      expect(onFiledrop.message).toContain("syncing");
      expect(onFiledrop.message).toContain("try again");
      expect(onFiledrop.message).not.toContain("connection problem");
      expect(onFiledrop.reportedCause).toBe(
        sanitizeForDisplay("the browser lost the socket"),
      );
    });
  });

  test.each(["inviter", "acceptor"] as const)(
    "a failed relay is reported on the %s seat's retryable alert",
    (seat) => {
      const relayFailure = new ConnectionError(
        "The connection did not open: no relay candidate was gathered. The " +
          "browser reported an error for relay server turns:relay.invalid:443 " +
          "(error 701: Failed to establish connection).",
        "transport",
      );
      const failure = failureFor("exchange", relayFailure, {
        channel: "browser",
        seat,
      });
      expect(failure.title).toBe("Exchange failed");
      expect(failure.reportedCause).toBe(relayFailure.message);
    },
  );

  test("a browser-raised exchange failure reports its own chain", () => {
    // The public web seat has no console relaying a rendered chain, so its
    // report is the escaped walk of the error raised in this browser.
    const failure = failureFor(
      "exchange",
      new Error("the data channel closed", {
        cause: new Error("ICE failed"),
      }),
    );
    expect(failure.reportedCause).toBe(
      "the data channel closed\ncaused by: ICE failed",
    );
  });

  test("an exchange failure with nothing to report gets no block", () => {
    // The label promises an account of the failure, so a block is offered only
    // where there is text to put in it. An `Error` always renders as something
    // ("Error" for an empty message); a terminal relayed with no message at all,
    // and a bare value thrown in this browser, are what render as nothing.
    expect(
      failureFor("exchange", new RelayedTerminalError("")).reportedCause,
    ).toBeUndefined();
    expect(failureFor("exchange", "  ").reportedCause).toBeUndefined();
  });

  test("a non-Error throw gets no report block, only the fixed message", () => {
    // A thrown non-Error's `String()` reads as `undefined` or
    // `[object Object]`, which would render under a label promising the
    // exchange's own account of the failure. Withheld outright, and the fixed
    // copy still reaches the operator.
    const fixedMessage =
      "The exchange could not be completed - usually a temporary " +
      "connection problem rather than an issue with your data.";
    const undefinedThrow = failureFor("exchange", undefined);
    expect(undefinedThrow.reportedCause).toBeUndefined();
    expect(undefinedThrow.message).toBe(fixedMessage);
    const objectThrow = failureFor("exchange", { code: 7 });
    expect(objectThrow.reportedCause).toBeUndefined();
    expect(objectThrow.message).toBe(fixedMessage);
  });

  test("a reported cause reaches the block escaped", () => {
    // The block is a display boundary like any other, so the escape the seat
    // applies everywhere else applies here: a terminal holding the ESC that
    // drives an ANSI sequence, and a bidi override, reaches the operator with
    // neither. Read off the escaper rather than restated, so a change to the
    // escape's own alphabet cannot leave a stale copy passing.
    const hostile = "\u001b[2J\u202eread ECONNRESET";
    const escaped = failureFor(
      "exchange",
      new RelayedTerminalError(hostile),
    ).reportedCause;
    expect(escaped).toBe(sanitizeForDisplay(hostile));
    expect(escaped).not.toContain("\u001b");
    expect(escaped).not.toContain("\u202e");
  });

  test("a filedrop exchange failure names the shared folder, not a connection", () => {
    // A filedrop run never opens a connection -- it rendezvouses through a synced
    // folder -- so the copy names the shared-state cause and keeps the retry.
    const failure = failureFor("exchange", new Error("no rendezvous"), {
      channel: "filedrop",
    });
    expect(failure.title).toBe("Exchange failed");
    expect(failure.message).toContain("shared folder");
    expect(failure.message).toContain("syncing");
    expect(failure.message).toContain("try again");
    expect(failure.message).not.toContain("connection problem");
  });

  test("a filedrop mounted-file 400 names the file as the cause", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(400, "POST /api/jobs failed with status 400"),
      { inputSource: WORK_FILE, channel: "filedrop" },
    );
    expect(failure.title).toBe("The console could not start this exchange");
    expect(failure.message).not.toContain("status 400");
    expect(failure.message).toContain("file");
    expect(failure.message).not.toContain("SFTP");
  });

  test("an sftp mounted-file 400 names both the file and the destination", () => {
    // The server returns the identical empty-bodied 400 for a vanished SFTP remote,
    // so on the sftp channel the copy names both causes.
    const failure = failureFor(
      "config",
      new JobApiRequestError(400, "POST /api/jobs failed with status 400"),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.title).toBe("The console could not start this exchange");
    expect(failure.message).not.toContain("status 400");
    expect(failure.message).toContain("SFTP");
  });

  test("a direct sftp run refused over its remote directory names the saved connection", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SFTP_URL_DIRECTORY_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe(
      "The saved SFTP connection's folder cannot be used",
    );
    expect(failure.message).toContain("Edit connection");
    expect(failure.message).toContain(". or ..");
    expect(failure.message).toContain("quick exchange");
    expect(failure.message).not.toContain("blank");
    expect(failure.message).not.toContain("status 400");
  });

  test("an sftp run refused over a console file as its credential names the saved connection", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe(
      "The saved SFTP connection uses one of the console's own files",
    );
    expect(failure.message).toContain("signing key");
    expect(failure.message).toContain("Edit connection");
    expect(failure.message).toContain("SFTP password or private key");
  });

  test("a quick exchange's sftp run refused over a console file keeps the start-over remedy", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.message).toContain(
      "Start over, choose Edit connection on the SFTP connection",
    );
    expect(failure.message).not.toContain("alcove.yaml");
  });

  test.each([
    [
      WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
      "another invitation this console created or accepted",
    ],
    [
      WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
      "already has alcove.yaml and .alcove.key, and the console left them",
    ],
  ] as const)(
    "a WebRTC run refused over the working folder's files (%s) says what is there and what to move",
    (reason, whose) => {
      const failure = failureFor(
        "exchange",
        new JobApiRequestError(400, "refused", undefined, reason),
        { inputSource: WORK_FILE, channel: "webrtc" },
      );
      expect(failure.category).toBe("config");
      expect(failure.retry).toBe("withheld");
      expect(failure.title).toBe(
        "Your working folder already has exchange files",
      );
      expect(failure.message).toContain(whose);
      expect(failure.message).toContain(
        "move alcove.yaml and .alcove.key out of your working folder",
      );
      expect(failure.message).toContain(
        "choose Open configuration in my folder",
      );
      expect(failure.message).toContain("Keep the .alcove.key you move");
    },
  );

  test("a run refused at its start over the working folder's files is worded as a refused mint", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        400,
        "refused",
        undefined,
        WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc" },
    );
    expect(failure.message).toBe(
      "The console did not start this exchange. " +
        keptWorkingFolderFilesSteps(["alcove.yaml", ".alcove.key"]),
    );
  });

  test("a WebRTC run whose working folder refused its files names the files and the mount, and offers a retry", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        500,
        "POST /api/jobs failed with status 500",
        undefined,
        WORKING_FOLDER_UNWRITABLE_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc" },
    );
    expect(failure.category).toBe("exchange");
    expect(failure.retry).toBe("offered");
    expect(failure.message).toBe(
      "The console could not write alcove.yaml and .alcove.key into the " +
        "working folder. Check that the folder is mounted writable, then try " +
        "again.",
    );
  });

  test("a WebRTC run of the opened configuration refused over its file sends the operator back to open it again", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        400,
        "refused",
        undefined,
        OPENED_CONFIGURATION_NOT_RUNNABLE_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc" },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe("The console did not run your alcove.yaml");
    expect(failure.message).toMatch(/Start over: the console opens/);
    expect(failure.message).not.toMatch(/coordination server/);
  });

  test("a WebRTC run refused for naming another coordination server sends the operator back to check it", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        400,
        "refused",
        undefined,
        COORDINATION_SERVER_CHANGED_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc" },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe("The coordination server or relay changed");
    expect(failure.message).toMatch(
      /Start over, move alcove.yaml and .alcove.key out of your working folder, check the coordination server and relay/,
    );
  });

  test("an accept refused for naming another coordination server offers the retry that sets it again", () => {
    const failure = failureFor(
      "exchange",
      new JobApiRequestError(
        400,
        "refused",
        undefined,
        COORDINATION_SERVER_CHANGED_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc", seat: "acceptor" },
    );
    expect(failure.category).toBe("exchange");
    expect(failure.retry).toBe("offered");
    expect(failure.title).toBe("The coordination server changed");
    expect(failure.message).toBe(
      "The console did not start this exchange. Its coordination server was " +
        "changed in another tab while the exchange was starting. Try again, " +
        "and leave that setting alone until this exchange finishes.",
    );
  });

  test("an accept whose coordination server the console refused asks for another invitation, with no retry", () => {
    const failure = failureFor(
      "exchange",
      new AcceptedSignalingServerUnsetError(true, "Correct the address."),
    );
    expect(failure.category).toBe("config");
    expect(failure.retry).toBe("withheld");
    expect(failure.title).toBe(
      "This console cannot use the invitation's coordination server",
    );
    expect(failure.message).toBe(
      "The console did not start this exchange: it cannot use the " +
        "coordination server this invitation names. Ask your partner for an " +
        "invitation through another coordination server.",
    );
  });

  test("an accept whose coordination server could not be set offers a retry", () => {
    const failure = failureFor(
      "exchange",
      new AcceptedSignalingServerUnsetError(false, "no answer"),
    );
    expect(failure.category).toBe("exchange");
    expect(failure.retry).toBe("offered");
    expect(failure.title).toBe("The coordination server could not be set");
    expect(failure.message).toBe(
      "The console did not start this exchange: its coordination server " +
        "setting changed, or the console did not answer, while the exchange " +
        "was starting. Try again.",
    );
  });

  test.each([
    [MOUNTED_KEY_FILE_ABSENT_REFUSAL, "Your working folder has no .alcove.key"],
    [
      MOUNTED_KEY_FILE_INVALID_REFUSAL,
      "The .alcove.key in your working folder cannot be read",
    ],
  ] as const)(
    "a run refused over the key file beside the configuration (%s) names that file",
    (reason, title) => {
      // Above the mounted-file copy: the input file is not at fault, and the
      // copy says what to put back and what to do without it.
      const failure = failureFor(
        "config",
        new JobApiRequestError(
          400,
          "POST /api/jobs failed with status 400",
          undefined,
          reason,
        ),
        { inputSource: WORK_FILE, channel: "filedrop" },
      );
      expect(failure.category).toBe("config");
      expect(failure.title).toBe(title);
      expect(failure.message).toContain("beside alcove.yaml");
      expect(failure.message).toContain("start again with alcove invite");
    },
  );

  test("a run refused over a key file a newer Alcove wrote says to update Alcove", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        MOUNTED_KEY_FILE_NEWER_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "filedrop" },
    );
    expect(failure).toMatchObject({
      category: "config",
      title:
        "The .alcove.key in your folder was written by a newer version of " +
        "Alcove",
      message: "Update Alcove, then open the configuration again.",
    });
  });

  test("a signed run in place refused over the file's own signing identity offers no conversion", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        MOUNTED_SIGNING_IDENTITY_MISMATCH_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "webrtc" },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe("This configuration names its own signing key");
    expect(failure.message).not.toContain("Convert");
    expect(failure.message).toContain("turn the signed receipt off");
    expect(failure.message).toContain("command line");
    expect(failure.message).toContain(
      "choose Use the key alcove.yaml names there if it is offered",
    );
  });

  test("a run refused over a changed SFTP server names the server, offers no retry, and offers alcove.yaml again", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "POST /api/jobs failed with status 400",
        undefined,
        SFTP_SERVER_CHANGED_REFUSAL,
        { host: "sftp.elsewhere.example", port: 2222, username: "county" },
      ),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.category).toBe("config");
    expect(failure.retry).toBe("withheld");
    expect(failure.reopensConfiguration).toBe(true);
    expect(failure.message).toBe(
      "Your credential was not used. Open alcove.yaml again and choose the " +
        "credential for sftp.elsewhere.example:2222 as county.",
    );
  });

  test("a changed-server refusal that names no server still says what to do", () => {
    const failure = failureFor(
      "config",
      new JobApiRequestError(
        400,
        "refused",
        undefined,
        SFTP_SERVER_CHANGED_REFUSAL,
      ),
      { inputSource: WORK_FILE, channel: "sftp" },
    );
    expect(failure.reopensConfiguration).toBe(true);
    expect(failure.message).toContain(
      "choose the credential for the new server.",
    );
  });

  test("the acceptor mounted-file 400 names its columns-step recovery", () => {
    // The acceptor's only config recovery button returns to its columns step (whose
    // own Back link re-selects the file), not a start-over that reaches the picker, so
    // the copy must name that control rather than the inviter's "Start over".
    const failure = failureFor(
      "config",
      new JobApiRequestError(400, "POST /api/jobs failed with status 400"),
      { inputSource: WORK_FILE, channel: "filedrop", seat: "acceptor" },
    );
    expect(failure.title).toBe("The console could not start this exchange");
    expect(failure.message).toContain("columns");
    expect(failure.message).toContain("choose a different file");
    expect(failure.message).not.toContain("Start over");
    // The inviter path keeps its start-over wording (its start-over reaches the picker).
    const inviter = failureFor(
      "config",
      new JobApiRequestError(400, "POST /api/jobs failed with status 400"),
      { inputSource: WORK_FILE, channel: "filedrop" },
    );
    expect(inviter.message).toContain("Start over and select it again");
  });

  test("a config fault that is not a mounted-file 400 keeps the generic copy", () => {
    // An inline-source create rejection, and a CLI prepare-time config fault, both
    // show the plain config message -- only the workFile 400 names the file.
    expect(
      failureFor("config", new JobApiRequestError(400, "x"), {
        inputSource: {
          kind: "inline",
          csv: "a,b",
        },
      }).title,
    ).toBe("Could not prepare the exchange");
    expect(
      failureFor("config", new JobApiRequestError(500, "x"), {
        inputSource: WORK_FILE,
      }).title,
    ).toBe("Could not prepare the exchange");
  });

  test("the prepare-time ceiling refusal reaches the operator with its remedies", () => {
    // core types the single-pass ceiling pre-flight as an OperatorConfigError, so
    // this alert shows the refusal's own text rather than generic exchange copy.
    // Checked against the real text core raises, not a copy that could drift.
    // The other half of the path -- a prepare-phase OperatorConfigError reaching
    // this builder as `config` at all -- is pinned in exchangeLifecycle.test.ts
    // against the same base type.
    const refusal = ceilingRefusal();
    expect(refusal).toBeInstanceOf(OperatorConfigError);
    const failure = failureFor("config", refusal, { inputSource: WORK_FILE });
    expect(failure.category).toBe("config");
    expect(failure.title).toBe("Could not prepare the exchange");
    expect(failure.message).toContain("exceed the single-pass limit");
    expect(failure.message).toContain("split the dataset into smaller batches");
  });

  test("a file that cannot supply the agreed keys gets fixed copy and no retry", () => {
    // The refusal's own message enumerates the agreed terms' key and field names,
    // which are partner-authored on every accept path, so the alert states the
    // condition instead of echoing them. Classified `config`, which is the
    // start-over affordance rather than the retryable `exchange` one: the same
    // file refuses identically however many times it runs.
    const failure = failureFor(
      "config",
      new LinkageTermsUnsatisfiableError(
        "this input cannot satisfy every linkage key the agreed terms declare: " +
          "1 of the 2 agreed linkage keys cannot be produced",
      ),
      { inputSource: WORK_FILE },
    );
    expect(failure.category).toBe("config");
    expect(failure.title).toBe(
      "This file cannot supply the linkage keys you agreed to",
    );
    expect(failure.message).not.toContain("agreed linkage keys cannot be");
    expect(failure.message).toContain("nothing left this device");
    expect(failure.message).toContain("settle new terms with your partner");
    // The same refusal over a file that read as several columns states no
    // delimiter remedy: the shortfall is the terms', not the reading's.
    expect(failure.message).not.toContain(CSV_DELIMITER_SINGLE_COLUMN_REMEDY);
  });

  test.each([
    ["host", "inviter.example.org@evil.example.org", "/api/"],
    ["path", "inviter.example.org", "/api/?x"],
  ] as const)(
    "the acceptor reads a %s refusal in full, with no retry offered",
    async (field, host, path) => {
      // The dial refuses an invitation endpoint that could move the connection,
      // before any peer exists. The refusal names the remedy -- a new invitation
      // from the partner -- so the alert shows the refusal itself and leaves out
      // the retryable `exchange` category, the only one the acceptor's "Try
      // again" is offered for (`AcceptorExchangeSection`) and whose copy would
      // call an endpoint the partner wrote a temporary connection problem.
      const refusal = await dialAsAcceptor(
        generateSharedSecret(),
        { channel: "webrtc", host, port: 3000, path },
        {
          peerFactory: () => {
            throw new Error("a Peer was constructed for a refused endpoint");
          },
        },
      ).catch((error: unknown) => error);

      const failure = failureFor("security", refusal, {
        channel: "browser",
        seat: "acceptor",
      });
      expect(failure.category).toBe("security");
      expect(failure.title).toBe("This invitation can no longer be used");
      expect(failure.message).toBe(
        sanitizeForDisplay(
          field === "host"
            ? WEBRTC_ENDPOINT_HOST_REFUSED
            : WEBRTC_ENDPOINT_PATH_REFUSED,
        ),
      );
      expect(failure.message).toContain(
        "Ask your partner to send a new invitation",
      );
    },
  );

  test("the run-boundary refusal over a file that read as one column states the delimiter remedy", () => {
    // A file separated by something other than the delimiter this party chose
    // reaches the run boundary as one column, and that delimiter is the
    // operator's own -- unlike the agreed terms the rest of this copy names.
    const failure = failureFor(
      "config",
      new LinkageTermsUnsatisfiableError(
        "this input cannot satisfy every linkage key the agreed terms declare: " +
          "2 of the 2 agreed linkage keys cannot be produced",
      ),
      {
        inputSource: WORK_FILE,
        seat: "inviter",
        singleColumnInput: true,
      },
    );
    expect(failure.message).toContain(CSV_DELIMITER_SINGLE_COLUMN_REMEDY);
  });

  test.each([
    COORDINATION_SERVER_CHANGED_REFUSAL,
    SFTP_CREDENTIAL_CONSOLE_FILE_REFUSAL,
    WORKING_FOLDER_UNWRITABLE_REFUSAL,
  ] as const)(
    "the acceptor's alert for the token %s alone is the one its refused create shows",
    (reason) => {
      expect(jobCreateRefusalFailure(reason, { seat: "acceptor" })).toEqual(
        failureFor(
          "config",
          new JobApiRequestError(500, "refused", undefined, reason),
          { inputSource: WORK_FILE, seat: "acceptor" },
        ),
      );
    },
  );
});
