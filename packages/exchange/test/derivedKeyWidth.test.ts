import { expect, test, describe } from "vitest";

// The width a fuzzy element declares, its ceiling, and the boundary that
// enforces it.

import PSI from "@openmined/psi.js";

import { exchangeTerms, resolveRole } from "../src/protocolSetup.ts";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import {
  declaredEffectiveKeyCount,
  FAN_OUT_CANDIDATES_PER_ELEMENT,
} from "@alcove/linkage-terms/fanOutFunctions";
import { fuzzyCandidateCeiling } from "@alcove/linkage-terms/fuzzyComparisons";

import { prepareForExchange, runExchange } from "../src/exchange.ts";
import type { ResolvedRunShape } from "../src/pairTableProjection.ts";
import { UsageError } from "@alcove/errors/errors";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { MAX_PSI_DECODE_ELEMENTS } from "@alcove/connection/frameSize";
import { recordingConnection } from "@alcove/connection/testing/recordingConnection";
import type {
  GenerateFuzzyComparisons,
  LinkageTerms,
  Output,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { CSVRow } from "@alcove/csv/file";
import type { PsiRole } from "../src/internal/psiRole.ts";

const psiLibrary = await PSI();

const BOTH_OUTPUT: Output = { expectsOutput: true, shareWithPartner: true };

// A `transpositions` element declares one candidate per PAIR of its value's
// positions, so an element whose transforms bound no width declares more than
// MAX_KEY_CANDIDATE_WIDTH and is refused where the width is derived. Every
// fixture below that must be admissible bounds that value the way
// EXCHANGE_REFERENCE.md tells an author to, and reads its ceiling at the bound.
const TRANSPOSITION_VALUE_BOUND = 10;

const boundToTranspositionWidth: TransformStep[] = [
  {
    function: "substring",
    params: { start: 1, length: TRANSPOSITION_VALUE_BOUND },
  },
];

function declaredCeiling(kind: GenerateFuzzyComparisons): number {
  return kind === "transpositions"
    ? fuzzyCandidateCeiling(kind, TRANSPOSITION_VALUE_BOUND)
    : fuzzyCandidateCeiling(kind);
}

// Two keys: the first declares the expansion under test, the second declares
// nothing, so a factor that landed on the wrong key is visible in the sum.
function termsWithFuzzyKey(kind: GenerateFuzzyComparisons): LinkageTerms {
  return {
    version: "1.0.0",
    identity: "Party",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "single-pass",
    output: BOTH_OUTPUT,
    deduplicate: false,
    linkageFields: [
      { name: "last_name", type: "last_name" },
      { name: "ssn", type: "ssn" },
    ],
    linkageKeys: [
      {
        name: "LN",
        elements: [
          {
            field: "last_name",
            generateFuzzyComparisons: kind,
            ...(kind === "transpositions"
              ? { transform: boundToTranspositionWidth }
              : {}),
          },
        ],
      },
      { name: "SSN", elements: [{ field: "ssn" }] },
    ],
  };
}

describe("both parties derive the same width with no round-trip", () => {
  const FUZZY_TERMS = termsWithFuzzyKey("transpositions");

  test("neither terms frame holds a width, and each side derives the other's", async () => {
    const [connA, connB] = createMessagePipe();
    const { conn: recordingA, sent: initiatorSent } =
      recordingConnection(connA);
    const { conn: recordingB, sent: responderSent } =
      recordingConnection(connB);
    const [a, b] = await Promise.all([
      exchangeTerms(recordingA, "initiator", FUZZY_TERMS, 10),
      exchangeTerms(
        recordingB,
        "responder",
        { ...FUZZY_TERMS, identity: "Partner" },
        50,
      ),
    ]);

    // Nothing on the wire holds a width, in either direction.
    for (const frame of [...initiatorSent, ...responderSent])
      expect(frame).not.toHaveProperty("effectiveKeyCount");

    // Each party derives the partner's width from the terms it was handed, and
    // the two derivations agree with each party's reading of its own.
    const expected = declaredCeiling("transpositions") + 1;
    expect(declaredEffectiveKeyCount(a.partnerTerms)).toBe(expected);
    expect(declaredEffectiveKeyCount(b.partnerTerms)).toBe(expected);
    expect(declaredEffectiveKeyCount(FUZZY_TERMS)).toBe(expected);
    expect([...a.warnings, ...b.warnings]).toEqual([]);
  });

  test.each([
    ["initiator", 10, 50],
    ["responder", 50, 10],
  ] as const)(
    "the derivation is the same whichever party resolves to the receiver (%s)",
    async (receivingRole, initiatorRecords, responderRecords) => {
      // A receiver-only expansion runs on one party alone, but the width is fixed
      // before either party holds the other's record count, so both derive the
      // receiver-case ceiling and neither is sized for a role it does not hold.
      expect(
        resolveRole(
          receivingRole,
          BOTH_OUTPUT,
          BOTH_OUTPUT,
          receivingRole === "initiator" ? initiatorRecords : responderRecords,
          receivingRole === "initiator" ? responderRecords : initiatorRecords,
        ),
      ).toBe("receiver" satisfies PsiRole);
      const [connA, connB] = createMessagePipe();
      const [a, b] = await Promise.all([
        exchangeTerms(connA, "initiator", FUZZY_TERMS, initiatorRecords),
        exchangeTerms(
          connB,
          "responder",
          { ...FUZZY_TERMS, identity: "Partner" },
          responderRecords,
        ),
      ]);
      const expected = declaredCeiling("transpositions") + 1;
      expect(declaredEffectiveKeyCount(a.partnerTerms)).toBe(expected);
      expect(declaredEffectiveKeyCount(b.partnerTerms)).toBe(expected);
    },
  );

  test("a frame holding a width on top of the terms proceeds without reading it", async () => {
    const [connA, connB] = createMessagePipe();
    const responder = exchangeTerms(connB, "responder", FUZZY_TERMS, 200);
    await connA.send({
      linkageTerms: FUZZY_TERMS,
      recordCount: 100,
      receiveCeiling: MAX_PSI_DECODE_ELEMENTS,
      effectiveKeyCount: 3,
      protocolVersion: PROTOCOL_VERSION,
    });
    await connA.receive();
    await connA.send({ decision: "proceed" });
    const result = await responder;
    expect(result.partnerRecordCount).toBe(100);
    // The stripped field decides nothing: the width is still the terms'.
    expect(declaredEffectiveKeyCount(result.partnerTerms)).toBe(
      declaredCeiling("transpositions") + 1,
    );
  });
});

describe("a party whose own cleaning fans out", () => {
  const plainTerms: LinkageTerms = {
    version: "1.0.0",
    identity: "Party",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy: "single-pass",
    output: BOTH_OUTPUT,
    deduplicate: false,
    linkageFields: [{ name: "last_name", type: "last_name" }],
    linkageKeys: [{ name: "LN", elements: [{ field: "last_name" }] }],
  };
  const metadata: Metadata = [
    {
      name: "last_name",
      type: "last_name",
      role: "linkage",
      isPayload: false,
    },
  ];
  const columns = ["last_name"];
  const splittingRows: Array<CSVRow> = [
    { last_name: "SMITH JONES" },
    { last_name: "BROWN" },
  ];
  const partnerRows: Array<CSVRow> = [
    { last_name: "JONES" },
    { last_name: "GREEN" },
    { last_name: "WHITE" },
  ];

  // What both parties run: the same agreed terms over the same columns, with the
  // splitting party's own rows and its partner's.
  interface PairShape {
    terms: LinkageTerms;
    metadata: Metadata;
    columns: string[];
    localRows: Array<CSVRow>;
    partnerRows: Array<CSVRow>;
  }

  const keyReadsTheSplitField: PairShape = {
    terms: plainTerms,
    metadata,
    columns,
    localRows: splittingRows,
    partnerRows,
  };

  // The same cleaning over terms whose only key reads a DIFFERENT field:
  // `last_name` is a declared linkage field the standardization splits, and no
  // key element names it.
  const keyReadsAnotherField: PairShape = {
    terms: {
      ...plainTerms,
      linkageFields: [
        { name: "ssn", type: "ssn" },
        { name: "last_name", type: "last_name" },
      ],
      linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
    },
    metadata: [
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
      ...metadata,
    ],
    columns: ["ssn", "last_name"],
    localRows: [
      { ssn: "559811301", last_name: "SMITH JONES" },
      { ssn: "322842281", last_name: "BROWN" },
    ],
    partnerRows: [
      { ssn: "559811301", last_name: "JONES" },
      { ssn: "111223333", last_name: "GREEN" },
      { ssn: "444556666", last_name: "WHITE" },
    ],
  };

  const splitOn = (field: string): Standardization => [
    {
      output: field,
      input: field,
      steps: [{ function: "split_on", params: { delimiter: " " } }],
    },
  ];

  interface Confirmation {
    role: PsiRole;
    localRecordCount: number;
    localDeclaredRecordCount: number;
  }

  async function runPair(
    shape: PairShape,
    standardization?: Standardization,
  ): Promise<Confirmation> {
    const [connA, connB] = createMessagePipe();
    let confirmation: Confirmation | undefined;
    await Promise.all([
      runExchange(
        connA,
        "initiator",
        prepareForExchange(
          {
            linkageTerms: { ...shape.terms, identity: "Splitting Co" },
            metadata: shape.metadata,
            ...(standardization !== undefined && { standardization }),
          },
          "Splitting Co",
          shape.localRows,
          shape.columns,
        ),
        {
          psiLibrary,
          onProtocolConfirmed: (
            _terms: LinkageTerms,
            role: PsiRole,
            shape: ResolvedRunShape,
          ) => {
            confirmation = {
              role,
              localRecordCount: shape.localRecordCount,
              localDeclaredRecordCount: shape.localDeclaredRecordCount,
            };
          },
        },
      ),
      runExchange(
        connB,
        "responder",
        prepareForExchange(
          {
            linkageTerms: { ...shape.terms, identity: "Plain Co" },
            metadata: shape.metadata,
          },
          "Plain Co",
          shape.partnerRows,
          shape.columns,
        ),
        { psiLibrary },
      ),
    ]);
    if (confirmation === undefined)
      throw new Error("the run confirmed no protocol shape");
    return confirmation;
  }

  test("declares the records its cleaning stands for, and role resolution reads them", async () => {
    // Two rows against the partner's three makes the splitting party the smaller
    // dataset -- the receiver -- until its own fan-out is counted, at which point
    // it is the larger and trends to sender. Nothing about the fan-out is on the
    // wire: the count is.
    const plain = await runPair(keyReadsTheSplitField);
    expect(plain.localRecordCount).toBe(splittingRows.length);
    expect(plain.localDeclaredRecordCount).toBe(splittingRows.length);
    expect(plain.role).toBe("receiver" satisfies PsiRole);

    const fanned = await runPair(keyReadsTheSplitField, splitOn("last_name"));
    expect(fanned.localDeclaredRecordCount).toBe(
      splittingRows.length * FAN_OUT_CANDIDATES_PER_ELEMENT,
    );
    // The shape's raw count stays this party's own rows: the fanned figure is
    // what it declared and what resolved the role, not what its file holds.
    expect(fanned.localRecordCount).toBe(splittingRows.length);
    expect(fanned.role).toBe("sender" satisfies PsiRole);
  });

  test("cleaning a field no linkage key reads declares nothing", async () => {
    // The same split, over terms whose only key reads another field. Nothing it
    // realizes reaches a key's round, so it stands for no extra record: the
    // party declares its rows and stays the smaller -- the receiver -- where
    // counting the split would have declared 20 times its rows and flipped it.
    const unread = await runPair(keyReadsAnotherField, splitOn("last_name"));
    expect(unread.localDeclaredRecordCount).toBe(unread.localRecordCount);
    expect(unread.localRecordCount).toBe(2);
    expect(unread.role).toBe("receiver" satisfies PsiRole);

    // The control on the same terms: split the field the key DOES read and the
    // declaration returns.
    const read = await runPair(keyReadsAnotherField, splitOn("ssn"));
    expect(read.localDeclaredRecordCount).toBe(
      read.localRecordCount * FAN_OUT_CANDIDATES_PER_ELEMENT,
    );
    expect(read.role).toBe("sender" satisfies PsiRole);
  });
});

describe("a declared width under a strategy that matches one value per record", () => {
  // Both shipped strategies resolve a candidate set, so the run boundary's
  // refusal is reached only by a strategy this build does not recognize. Cast
  // because no such member exists yet -- which is the case this pins.
  const unlistedStrategyTerms = (base: LinkageTerms): LinkageTerms =>
    ({ ...base, linkageStrategy: "two-pass" }) as unknown as LinkageTerms;

  test("runExchange refuses it before anything goes on the wire", async () => {
    const fuzzyTerms = termsWithFuzzyKey("adjacent_years");
    const metadata: Metadata = [
      {
        name: "last_name",
        type: "last_name",
        role: "linkage",
        isPayload: false,
      },
      { name: "ssn", type: "ssn", role: "linkage", isPayload: false },
    ];
    // Prepared under a strategy that resolves a candidate set, then given the
    // unrecognized one, the way a caller that skipped prepareForExchange could.
    const prepared = prepareForExchange(
      {
        linkageTerms: { ...fuzzyTerms, linkageStrategy: "single-pass" },
        metadata,
      },
      "Party",
      [{ last_name: "SMITH", ssn: "223456789" }],
      ["last_name", "ssn"],
    );
    prepared.linkageTerms = unlistedStrategyTerms(fuzzyTerms);
    const failIfUsed = (): never => {
      throw new Error("the connection was used past the width refusal");
    };
    const run = runExchange(
      { send: failIfUsed, receive: failIfUsed, close: failIfUsed },
      "initiator",
      prepared,
      { psiLibrary },
    );
    await expect(run).rejects.toThrow(UsageError);
    await expect(run).rejects.toThrow(/matches one value per record/);
    await expect(run).rejects.not.toThrow(/partner/);
  });
});
