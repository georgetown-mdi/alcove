import { describe, expect, test } from "vitest";

import { createMessagePipe } from "@alcove/connection/messageConnection";
import { exchangeTerms } from "@alcove/exchange/protocolSetup";

import { TERMS_DIFFER } from "@alcove/failure-causes/termsDifference";
import { failureFor } from "@exchange/runFailure";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A browser exchange the linkage terms stop: each party's alert states the
// difference from its own side. The responder refuses on the algorithm, and the
// initiator meets that refusal through the responder's abort.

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

/** Each party's failure, the responder's terms having `other` in place. */
async function bothFailures(
  other: Partial<LinkageTerms> = { algorithm: "psi-c" },
): Promise<{
  initiator: unknown;
  responder: unknown;
}> {
  const [initiatorConn, responderConn] = createMessagePipe();
  const [initiator, responder] = await Promise.allSettled([
    exchangeTerms(initiatorConn, "initiator", terms, 1),
    exchangeTerms(responderConn, "responder", { ...terms, ...other }, 1),
  ]);
  if (initiator.status !== "rejected" || responder.status !== "rejected")
    throw new Error("expected both parties to refuse");
  return { initiator: initiator.reason, responder: responder.reason };
}

/** The failure of a party sending no column, at a partner that asks for
 * `asked`. */
async function refusedOverUnsent(
  asked: Array<string>,
  partner: Partial<LinkageTerms> = {},
  sent: Array<string> = [],
  received?: Array<string>,
): Promise<unknown> {
  const named = (names: Array<string>) => names.map((name) => ({ name }));
  const [initiatorConn, responderConn] = createMessagePipe();
  const [initiator] = await Promise.allSettled([
    exchangeTerms(
      initiatorConn,
      "initiator",
      {
        ...terms,
        payload: {
          send: named(sent),
          ...(received !== undefined && { receive: named(received) }),
        },
      },
      1,
    ),
    exchangeTerms(
      responderConn,
      "responder",
      {
        ...terms,
        payload: { receive: named(asked) },
        ...partner,
      },
      1,
    ),
  ]);
  if (initiator.status !== "rejected")
    throw new Error("expected the partner to refuse");
  return initiator.reason;
}

describe("a partner that stopped over a column the acceptor does not send", () => {
  const acceptor = { channel: "browser", seat: "acceptor" } as const;

  test("sends the acceptor back to its columns, then to its partner", async () => {
    const failure = failureFor(
      "exchange",
      await refusedOverUnsent(['a\\b", "c']),
      acceptor,
    );
    expect(failure).toMatchObject({
      category: "config",
      title: "Your partner asked for a column you do not send",
      invitationMayResolve: true,
    });
    expect(failure.settingsCannotResolve).toBeUndefined();
    expect(failure.reportedCause).toBeUndefined();
    expect(failure.message).toContain(
      "choose Back to your columns, set it to be sent to your partner, ask " +
        "your partner to start their side again, and start the exchange.",
    );
    expect(failure.message).toMatch(
      /If your partner made the invitation in the web app for a single exchange, that invitation cannot run again: ask for a new one, accept it, and set the column to be sent there\.$/,
    );
    expect(failure.message).toContain(
      'Your partner asked for "a\\\\b"", ""c", and your column settings',
    );
    expect(failure.message).not.toContain("Ask your partner for a new");
  });

  test("names at most five columns and counts the rest", async () => {
    const failure = failureFor(
      "exchange",
      await refusedOverUnsent(["a", "b", "c", "d", "e", "f", "g"]),
      acceptor,
    );
    expect(failure.message).toContain('"d", "e", and 2 more, and your');
  });

  test("says so where the acceptor also sends a column not asked for", async () => {
    const failure = failureFor(
      "exchange",
      await refusedOverUnsent(["phone"], {}, ["fax"]),
      acceptor,
    );
    expect(failure.message).toContain(
      "You also send a column your partner did not ask for",
    );
  });

  test("another differing term keeps the step for the terms", async () => {
    const failure = failureFor(
      "exchange",
      await refusedOverUnsent(["phone"], { algorithm: "psi-c" }),
      acceptor,
    );
    expect(failure).toMatchObject({
      title: TERMS_DIFFER,
      settingsCannotResolve: true,
    });
  });

  test("a column the partner does not send keeps the step for the terms", async () => {
    const failure = failureFor(
      "exchange",
      await refusedOverUnsent(["phone"], {}, [], ["notes"]),
      acceptor,
    );
    expect(failure).toMatchObject({
      title: TERMS_DIFFER,
      settingsCannotResolve: true,
    });
    expect(failure.reportedCause).toContain(
      'You expect the column "notes", and your partner does not send it.',
    );
  });
});

describe("a terms refusal at each seat", () => {
  test("names this party's value as its own and the partner's as the partner's", async () => {
    const { initiator, responder } = await bothFailures();
    expect(failureFor("exchange", initiator).reportedCause).toBe(
      "Your partner stopped the exchange because the linkage terms differ. " +
        "You chose to reveal the matched identifiers, and your partner chose " +
        "count only.",
    );
    expect(failureFor("exchange", responder).reportedCause).toBe(
      "Your partner's linkage terms and yours differ. " +
        "You chose count only, and your partner chose to reveal the matched " +
        "identifiers.",
    );
  });

  test.each([
    {
      term: "the linkage strategy",
      other: { linkageStrategy: "single-pass" },
      initiator:
        "You chose one key at a time, and your partner chose all keys at once.",
      responder:
        "You chose all keys at once, and your partner chose one key at a time.",
    },
    {
      term: "who receives the results",
      other: { output: { expectsOutput: false, shareWithPartner: true } },
      initiator:
        "You give your partner the results, and your partner does not expect " +
        "them.",
      responder:
        "You do not expect the results, and your partner gives them to you.",
    },
  ] as const)(
    "names $term in one form at both seats",
    async ({ other, ...says }) => {
      const reasons = await bothFailures(other);
      for (const side of ["initiator", "responder"] as const) {
        const cause = failureFor("exchange", reasons[side]).reportedCause;
        expect(cause?.slice(cause.indexOf(". ") + 2)).toBe(says[side]);
      }
    },
  );

  const PLAN =
    "Your partner's linkage terms and yours differ, so the exchange stopped " +
    "before any linkage key or payload was sent. One of you applies the " +
    "other's terms, or you both agree on new ones, then you both run the " +
    "exchange again.";
  const INVITER_STEP =
    "Choose Start over with a fresh invitation, and send your partner an " +
    "invitation with the terms you agree on.";
  const ACCEPTOR_STEP =
    "Ask your partner for a new invitation with the terms you agree on, " +
    "then choose Start over with a fresh invitation to accept it.";

  test.each([
    { seat: "inviter", side: "responder", step: INVITER_STEP },
    { seat: "inviter", side: "initiator", step: INVITER_STEP },
    { seat: "acceptor", side: "responder", step: ACCEPTOR_STEP },
    { seat: "acceptor", side: "initiator", step: ACCEPTOR_STEP },
  ] as const)(
    "the $seat seat's alert gives the shared plan, then its next step ($side)",
    async ({ seat, side, step }) => {
      const failure = failureFor("exchange", (await bothFailures())[side], {
        channel: "browser",
        seat,
      });
      expect(failure).toMatchObject({
        category: "config",
        title: TERMS_DIFFER,
        message: `${PLAN} ${step}`,
        settingsCannotResolve: true,
        retry: "withheld",
      });
      expect(failure.message).not.toContain("psi-c");
    },
  );
});
