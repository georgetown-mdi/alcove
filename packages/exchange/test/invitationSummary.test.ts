import { describe, expect, test } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { withholdsSenderAssociationTable } from "@alcove/linkage-terms/linkageTermsPolicy";
import { resolveLinkageCardinality } from "../src/exchange.ts";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { assertPayloadSendDisclosed } from "../src/payloadExchange.ts";
import { resolveRole } from "../src/protocolSetup.ts";
import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageTerms,
  Output,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";

const LINKAGE_ONLY_COLUMNS = ["ssn", "first_name", "last_name", "dob"];

// A linkable column set (ssn + names + dob give satisfiable keys) that ALSO
// declares two columns as sent: `notes` as payload and `member_id` as the
// row identifier.
const DISCLOSING_METADATA: Metadata = [
  ...inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  { name: "notes", type: "other", role: "payload", isPayload: true },
  {
    name: "member_id",
    type: "identifier",
    role: "identifier",
    isPayload: true,
  },
];

describe("the consent summary's withheld-table register", () => {
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);

  /** The output shape that makes the inviting party the sole receiver. */
  const SOLE_RECEIVER: Output = {
    expectsOutput: true,
    shareWithPartner: false,
  };

  /** The terms of the one invitation shape whose exchange closes the grouping. */
  const WITHHOLDING_TERMS: LinkageTerms = {
    ...baseTerms,
    linkageStrategy: "single-pass",
    output: SOLE_RECEIVER,
    payload: { send: [], receive: [] },
  };

  test("rests on role resolution rather than on an assumption about it", () => {
    // The seat the verdict reads: the accepting party mirrors to no
    // entitlement, and role resolution makes the entitled party the receiver
    // whatever the record counts -- so the accepting party is the sender the
    // run's rule covers. Both count orders, since the work-minimizing branch
    // would seat the smaller dataset as the receiver had the one-sided branch
    // stopped being taken.
    const accepted = deriveAcceptedLinkageTerms(WITHHOLDING_TERMS, "Acceptor");
    expect(accepted.output.expectsOutput).toBe(false);
    for (const [acceptorCount, inviterCount] of [
      [1, 5000],
      [5000, 1],
    ])
      expect(
        resolveRole(
          "responder",
          accepted.output,
          WITHHOLDING_TERMS.output,
          acceptorCount,
          inviterCount,
        ),
      ).toBe("sender");
    // And the rule itself, asked with the state that run would hold, rather
    // than the summary's answer restated.
    expect(
      withholdsSenderAssociationTable(accepted.output.expectsOutput, false),
    ).toBe(true);
  });

  test("is enforced by the guard that stops a disclosing acceptor", () => {
    // What puts the verdict in the enforced register rather than the likely
    // one: the declared-empty request mirrors to an empty acceptor `send`,
    // held to exactly the columns that party's metadata discloses before any
    // data moves. A file that would transmit one stops there instead of
    // reaching the rounds with the table exchanged.
    const accepted = deriveAcceptedLinkageTerms(WITHHOLDING_TERMS, "Acceptor");
    expect(accepted.payload?.send).toEqual([]);
    expect(() =>
      assertPayloadSendDisclosed(
        accepted.payload,
        DISCLOSING_METADATA,
        accepted.output,
      ),
    ).toThrow(/payload.send/);
    expect(() =>
      assertPayloadSendDisclosed(accepted.payload, metadata, accepted.output),
    ).not.toThrow();
  });
});

describe("the consent summary's withheld-table register, mirrored", () => {
  // The other direction of the same line, read at the seat where the ACCEPTING
  // party declares a grouping of its own: there the inviting party is the one
  // handed no result, and what its process still reads of the grouping is what
  // the surfaces select on.
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);

  /** The terms whose exchange closes the grouping to the INVITING party. */
  const WITHHOLDING_TERMS: LinkageTerms = {
    ...baseTerms,
    linkageStrategy: "single-pass",
    output: { expectsOutput: false, shareWithPartner: true },
    payload: { send: [], receive: [] },
  };

  test("rests on role resolution rather than on an assumption about it", () => {
    // The accepting party is the entitled one here, so role resolution seats
    // it as the receiver and leaves the inviting party the sender the rule
    // covers -- whatever the record counts.
    const accepted = deriveAcceptedLinkageTerms(WITHHOLDING_TERMS, "Acceptor");
    expect(accepted.output.expectsOutput).toBe(true);
    for (const [acceptorCount, inviterCount] of [
      [1, 5000],
      [5000, 1],
    ])
      expect(
        resolveRole(
          "responder",
          accepted.output,
          WITHHOLDING_TERMS.output,
          acceptorCount,
          inviterCount,
        ),
      ).toBe("receiver");
    expect(
      withholdsSenderAssociationTable(
        WITHHOLDING_TERMS.output.expectsOutput,
        false,
      ),
    ).toBe(true);
  });

  test("is the shape the accept seat offers its own control on", () => {
    // The two halves meet here: this is a reachable acceptance, and its
    // derived cardinality is the one the accepting party's own grouping makes.
    const accepted = deriveAcceptedLinkageTerms(
      WITHHOLDING_TERMS,
      "Acceptor",
      true,
    );
    expect(accepted.deduplicate).toBe(true);
    expect(
      resolveLinkageCardinality(accepted, WITHHOLDING_TERMS).cardinality,
    ).toBe("many-to-one");
  });
});

describe("the consent summary's padded-slice marker", () => {
  test("no built-in key slices a padded value", () => {
    // A higher-ranked marker can mask "padded slice"; the built-in keys are
    // kept out of that case by never slicing after a pad.
    for (const key of DEFAULT_LINKAGE_RULE_SET.linkageKeys)
      for (const element of key.elements) {
        const functions = (element.transform ?? []).map(
          (step) => step.function,
        );
        const padAt = functions.indexOf("pad_left");
        expect(
          padAt === -1 || !functions.slice(padAt + 1).includes("substring"),
          `${key.name} ${element.field}`,
        ).toBe(true);
      }
  });
});

// --- The displayed param against the executed one ----------------------------

describe("a transform param the consent summary displays", () => {
  const documentWith = (elements: TransformStep[][]) => ({
    version: "1.0.0",
    identity: "Inviter",
    date: "2025-01-01",
    algorithm: "psi",
    output: { expectsOutput: true, shareWithPartner: false },
    deduplicate: false,
    linkageFields: [{ name: "ssn", type: "ssn" }],
    linkageKeys: [
      {
        name: "K",
        elements: elements.map((transform, index) => ({
          field: "ssn",
          name: `e${index}`,
          transform,
        })),
      },
    ],
  });

  test("a regex step with no pattern never reaches the display", () => {
    // An absent pattern is refused at decode, so no summary of the step is
    // composed.
    const steps: TransformStep[] = [
      { function: "replace_regex", params: { replacement: "Z" } },
    ];
    expect(() => parseLinkageTerms(documentWith([steps]))).toThrow(
      /replace_regex pattern must be declared/,
    );
  });
});
