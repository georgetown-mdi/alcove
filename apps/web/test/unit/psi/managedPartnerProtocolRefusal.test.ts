import {
  ConnectionError,
  PartnerProtocolRefusalError,
} from "@alcove/errors/errors";
import {
  TermsChangeRefusedError,
  exchangeTerms,
} from "@alcove/exchange/protocolSetup";
import { runKex, supportedVersions } from "@alcove/session/kex";

import { afterEach, describe, expect, test, vi } from "vitest";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import { buildOutputTable } from "@alcove/exchange/payloadExchange";
import { createMessagePipe } from "@alcove/connection/messageConnection";

import {
  benignRerunOutcome,
  rerunFailureLastRun,
} from "@psi/managed/managedRun";
import {
  classifyManagedRunFailure,
  managedRunFailureFromRecord,
  managedRunRetryable,
} from "@recurring/managedRunLaunchModel";
import {
  lastRunMayHaveSentPayload,
  runHistoryEntries,
} from "@recurring/managedDetailModel";
import {
  lastRunSchema,
  parseManagedExchangeRecord,
} from "@psi/managed/managedExchangeRecord";
import { PARTNER_PROTOCOL_REFUSAL_TITLE } from "@psi/managed/managedFailureCopy";
import { betweenVisitNotice } from "@psi/managed/betweenVisitNotice";
import { deriveManagedFailureTier } from "@psi/managed/managedFailureTiers";
import { failureFor } from "@exchange/runFailure";
import { savedExchangeRow } from "@recurring/savedExchangesModel";

import { managedRecordFixture as record } from "../../utils/managedRecordFixture";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";
import type { OlderVersionSide } from "@alcove/errors/errors";

const build = vi.hoisted(() => ({ console: false }));

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => build.console },
  ),
);

afterEach(() => {
  build.console = false;
});

const NOW = Date.parse("2026-07-14T12:00:00.000Z");
const RUN_AT = "2026-07-14T09:00:00.000Z";

const terms: LinkageTerms = {
  version: "1.0.0",
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
};

/** The refusal the joiner raises at a partner's PSI setup out of order. */
const SETUP_REFUSAL_MESSAGE =
  "client protocol error: PSI server setup is not in strictly ascending element order";

/** The initiator's refusal of a responder message with no record count. */
async function termsMessageRefusal(): Promise<Error> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const initiator = exchangeTerms(initiatorConn, "initiator", terms, 1);
  await responderConn.receive();
  await responderConn.send({
    linkageTerms: terms,
    decision: "proceed",
    protocolVersion: PROTOCOL_VERSION,
  });
  await responderConn.receive();
  return (await initiator.catch((error: unknown) => error)) as Error;
}

/** The initiator's error for the responder's own abort at the terms exchange. */
async function partnerTermsAbort(): Promise<Error> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const initiator = exchangeTerms(initiatorConn, "initiator", terms, 1);
  await responderConn.receive();
  await responderConn.send({
    linkageTerms: terms,
    decision: "abort",
    protocolVersion: PROTOCOL_VERSION,
    abortReasons: ["the operator declined the terms"],
  });
  return (await initiator.catch((error: unknown) => error)) as Error;
}

/** The result build's refusal of a payload with no row for a matched record. */
function unusablePayloadRefusal(): Error {
  try {
    buildOutputTable([[0], [4]], [{ id: "1" }], [], {
      columns: ["note"],
      rowIndices: [],
      rows: [],
    });
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected a refusal of the partner payload, got a table");
}

/** Each refusal as it reaches a surface: bare from the PSI engine, behind the
 * transport wrap the message bridge adds, from the terms exchange, and from
 * the result build. */
async function refusals(): Promise<Array<[string, Error]>> {
  const setup = new PartnerProtocolRefusalError(SETUP_REFUSAL_MESSAGE);
  return [
    ["a PSI setup", setup],
    [
      "a wrapped PSI setup",
      new ConnectionError("receive failed", "transport", { cause: setup }),
    ],
    ["a terms message", await termsMessageRefusal()],
    ["a payload no result can be built from", unusablePayloadRefusal()],
  ];
}

const stamped: ManagedExchangeLastRun = {
  at: RUN_AT,
  outcome: "failed",
  failureKind: "partner-protocol-refusal",
};

const ONE_SHOT_MESSAGE =
  "The exchange stopped because your partner's data did not follow the " +
  "exchange protocol, and running it again stops the same way. Ask your " +
  "partner to check that they run a current version of Alcove.";

const REFUSED =
  "Your partner's data did not follow the exchange protocol. Later runs stop " +
  "the same way until this is settled.";

const MANAGED_MESSAGE =
  `${REFUSED} Ask your partner to check that they run a current version of ` +
  "Alcove.";

const RECORDED_MESSAGE =
  `${REFUSED} Check with your partner which version of Alcove each of you ` +
  "runs: whoever runs the older one updates it.";

const VERSION_MISMATCH_TITLE =
  "You and your partner run different versions of Alcove";

// The partner may run Alcove in a browser, on the command line, or in a
// console, and nothing the run receives says which, so the copy names how each
// updates.
const HOW_EACH_PARTY_UPDATES =
  "In a browser, reloading the page updates it; on the command line, " +
  "updating to the latest version does (in a container, by pulling the " +
  "latest image or moving a pinned version to it), and a console also " +
  "needs a restart.";

const VERSION_MISMATCH_REMEDY: Record<OlderVersionSide, string> = {
  partner:
    "Your partner runs the older version: ask them to update Alcove. " +
    HOW_EACH_PARTY_UPDATES,
  "this-party": "This page runs the older version: reload it to update Alcove.",
  unknown:
    "Whichever of you runs the older version updates Alcove. " +
    HOW_EACH_PARTY_UPDATES,
};

/** The responder's refusal of an initiator advertising `advertised`. */
async function versionMismatch(advertised: unknown): Promise<Error> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const responder = exchangeTerms(responderConn, "responder", terms, 1);
  await initiatorConn.send({
    linkageTerms: terms,
    recordCount: 1,
    receiveCeiling: 1,
    protocolVersion: advertised,
  });
  await initiatorConn.receive();
  return (await responder.catch((error: unknown) => error)) as Error;
}

const versionMismatches: ReadonlyArray<[unknown, OlderVersionSide]> = [
  [PROTOCOL_VERSION - 1, "partner"],
  [PROTOCOL_VERSION + 1, "this-party"],
  ["2", "unknown"],
];

describe("a one-shot exchange that refused its partner's data", () => {
  test.each(["inviter", "acceptor"] as const)(
    "the %s seat's alert states the refusal and its step, with no retry",
    async (seat) => {
      for (const [, refusal] of await refusals()) {
        const failure = failureFor("exchange", refusal, {
          channel: "browser",
          seat,
        });
        expect(failure).toMatchObject({
          category: "config",
          title: PARTNER_PROTOCOL_REFUSAL_TITLE,
          message: ONE_SHOT_MESSAGE,
          settingsCannotResolve: true,
          retry: "withheld",
        });
        expect(failure.message).not.toMatch(/try again/i);
      }
    },
  );

  test("shows what was refused under the label", () => {
    const failure = failureFor(
      "exchange",
      new PartnerProtocolRefusalError(SETUP_REFUSAL_MESSAGE),
    );
    expect(failure.reportedCause).toBe(SETUP_REFUSAL_MESSAGE);
  });

  test("a version mismatch names which party runs the older version, or that the versions differ", async () => {
    for (const [advertised, older] of versionMismatches) {
      const failure = failureFor("exchange", await versionMismatch(advertised));
      expect(failure).toMatchObject({
        category: "config",
        title: VERSION_MISMATCH_TITLE,
        message:
          "The exchange stopped because you and your partner run different " +
          "versions of Alcove, and running it again stops the same way. " +
          VERSION_MISMATCH_REMEDY[older],
        retry: "withheld",
        reportedCause: expect.stringContaining("incompatible Alcove version"),
      });
    }
  });

  test("at the key exchange, the newer party is told how a partner on either kind of build updates, and the older to reload", async () => {
    const [a, b] = createMessagePipe();
    const offer = (protocol: Array<number>) => ({
      kex: supportedVersions().kex,
      protocol,
      envelope: [1],
    });
    const psk = new Uint8Array(32).fill(0x42);
    const [older, newer] = await Promise.all([
      runKex(a, "initiator", psk, true, { history: [] }, offer([1])).catch(
        (error: unknown) => error,
      ),
      runKex(b, "responder", psk, true, { history: [] }, offer([2])).catch(
        (error: unknown) => error,
      ),
    ]);
    for (const [refusal, side] of [
      [older, "this-party"],
      [newer, "partner"],
    ] as const)
      expect(failureFor("exchange", refusal).message).toBe(
        "The exchange stopped because you and your partner run different " +
          "versions of Alcove, and running it again stops the same way. " +
          VERSION_MISMATCH_REMEDY[side],
      );
    expect(failureFor("exchange", newer).message).toContain(
      "updating to the latest version",
    );
  });

  test("a console that runs the older version is told to update Alcove, not reload", async () => {
    build.console = true;
    const mismatch = await versionMismatch(PROTOCOL_VERSION + 1);
    const remedy =
      "This console runs the older version: update Alcove to the latest " +
      "version (in a container, pull the latest image, or move a pinned " +
      "version to it), then start the console again.";
    expect(failureFor("exchange", mismatch).message).toBe(
      "The exchange stopped because you and your partner run different " +
        "versions of Alcove, and running it again stops the same way. " +
        remedy,
    );
    expect(
      classifyManagedRunFailure(
        mismatch,
        { atLaunch: record(), afterRun: record({ lastRun: stamped }) },
        undefined,
        NOW,
        true,
      ),
    ).toMatchObject({ message: expect.stringContaining(remedy) });
    const partner = failureFor(
      "exchange",
      await versionMismatch(PROTOCOL_VERSION - 1),
    );
    expect(partner.message).toContain(VERSION_MISMATCH_REMEDY.partner);
  });

  test("a terms change this party did not take on keeps its own alert", () => {
    const failure = failureFor(
      "exchange",
      new TermsChangeRefusedError("linkage terms are incompatible", {
        received: undefined,
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: ["algorithm"],
      }),
    );
    expect(failure.title).not.toBe(PARTNER_PROTOCOL_REFUSAL_TITLE);
  });

  test("the partner's own abort at the terms exchange keeps the retryable alert", async () => {
    const failure = failureFor("exchange", await partnerTermsAbort());
    expect(failure.category).toBe("exchange");
    expect(failure.retry).toBe("offered");
    expect(failure.title).not.toBe(PARTNER_PROTOCOL_REFUSAL_TITLE);
  });
});

describe("a managed exchange that refused its partner's data", () => {
  test("records the refusal as its own kind, whatever the phase", async () => {
    for (const [, refusal] of await refusals())
      for (const dataExchangeStarted of [false, true]) {
        const lastRun = rerunFailureLastRun(
          refusal,
          Date.parse(RUN_AT),
          false,
          dataExchangeStarted,
        );
        expect(lastRun).toEqual(stamped);
        expect(lastRunSchema.safeParse(lastRun).success).toBe(true);
        expect(benignRerunOutcome(refusal, dataExchangeStarted)).toBe(
          "partner-protocol-refusal",
        );
      }
  });

  test("a run the operator stopped records cancelled even where its teardown raised the refusal", async () => {
    for (const [, refusal] of await refusals())
      expect(
        rerunFailureLastRun(refusal, Date.parse(RUN_AT), true, true),
      ).toEqual({ at: RUN_AT, outcome: "failed", failureKind: "cancelled" });
  });

  test("a terms change this party did not take on keeps its own kind", () => {
    const refusal = new TermsChangeRefusedError(
      "linkage terms are incompatible",
      {
        received: undefined,
        sent: undefined,
        partnerDeduplicate: undefined,
        otherTerms: ["algorithm"],
      },
    );
    expect(benignRerunOutcome(refusal, true)).toBeUndefined();
    expect(
      rerunFailureLastRun(refusal, Date.parse(RUN_AT), false, true),
    ).toEqual({ at: RUN_AT, outcome: "failed", failureKind: "terms-change" });
  });

  test("the partner's own abort at the terms exchange keeps the transport kind", async () => {
    const abort = await partnerTermsAbort();
    expect(rerunFailureLastRun(abort, Date.parse(RUN_AT), false, true)).toEqual(
      { at: RUN_AT, outcome: "failed", failureKind: "transport" },
    );
    expect(benignRerunOutcome(abort, true)).toBeUndefined();
  });

  test("a live launch and the next visit state the refusal and its step, with no retry", () => {
    const refusal = new PartnerProtocolRefusalError(SETUP_REFUSAL_MESSAGE);
    const live = classifyManagedRunFailure(
      refusal,
      { atLaunch: record(), afterRun: record({ lastRun: stamped }) },
      undefined,
      NOW,
      true,
    );
    const recorded = managedRunFailureFromRecord(
      record({ lastRun: stamped }),
      undefined,
      NOW,
    );
    for (const [failure, message] of [
      [live, MANAGED_MESSAGE],
      [recorded, RECORDED_MESSAGE],
    ] as const) {
      if (failure === undefined)
        throw new Error("expected the partner-protocol-refusal alert");
      expect(failure.kind).toBe("partner-protocol-refusal");
      expect(failure.message).toBe(message);
      expect(managedRunRetryable(failure)).toBe(false);
    }
    expect(live.reportedCause).toBe(SETUP_REFUSAL_MESSAGE);
    expect(recorded !== undefined && recorded.reportedCause).toBeUndefined();
  });

  test("a live launch refused over a version mismatch names which party runs the older version", async () => {
    for (const [advertised, older] of versionMismatches) {
      const live = classifyManagedRunFailure(
        await versionMismatch(advertised),
        { atLaunch: record(), afterRun: record({ lastRun: stamped }) },
        undefined,
        NOW,
        true,
      );
      expect(live).toMatchObject({
        kind: "partner-protocol-refusal",
        title:
          older === "this-party"
            ? "You need to do something before the next run"
            : "You need to settle something with your partner",
        message:
          `${VERSION_MISMATCH_TITLE}. Later runs stop the same way until ` +
          `this is ${older === "this-party" ? "fixed" : "settled"}. ` +
          VERSION_MISMATCH_REMEDY[older],
      });
    }
  });

  test("an unattended run's notification, list row, and history name the state", () => {
    const stored = record({ lastRun: stamped });
    expect(deriveManagedFailureTier(stored, undefined, NOW)).toBe(
      "partner-protocol-refusal",
    );
    const notice = betweenVisitNotice({
      record: stored,
      local: undefined,
      caughtUpMisses: 0,
      disposition: "failed",
      now: NOW,
    });
    expect(notice?.kind).toBe("partner-protocol-refusal");
    expect(notice?.body).toBe(
      `${stored.label}: Your partner's data did not follow the exchange ` +
        "protocol. Check with your partner which version of Alcove each of " +
        "you runs: whoever runs the older one updates it. Later runs stop the " +
        "same way until this is settled.",
    );
    expect(savedExchangeRow(stored, undefined, NOW).status).toMatch(
      /^Last run stopped: your partner's data did not follow the exchange protocol \(.*\); check your Alcove versions with your partner$/,
    );
    const [entry] = runHistoryEntries({
      exchangeFile: stored.exchangeFile,
      lastRun: stamped,
    });
    expect(entry.failure).toBe(
      "your partner's data did not follow the exchange protocol",
    );
    // Refused at any point after the handshake, so whether data reached the
    // partner is not ruled out.
    expect(entry.disclosure).not.toMatch(/^Nothing was disclosed/);
    expect(lastRunMayHaveSentPayload({ lastRun: stamped })).toBe(true);
  });

  test("a record an earlier build stamped for the same refusal still loads", () => {
    // The shape an earlier build wrote: the refusal recorded as a connection
    // failure, with no kind of its own. It reads unchanged and keeps the
    // connection state it showed before.
    const earlier = JSON.parse(
      JSON.stringify({
        ...record({
          lastRun: { at: RUN_AT, outcome: "failed", failureKind: "transport" },
        }),
        schemaVersion: "alcove-managed-exchange/v4",
      }),
    ) as unknown;
    const loaded = parseManagedExchangeRecord(earlier);
    expect(loaded.lastRun).toEqual({
      at: RUN_AT,
      outcome: "failed",
      failureKind: "transport",
    });
    expect(managedRunFailureFromRecord(loaded, undefined, NOW)?.kind).toBe(
      "transport",
    );
  });
});
