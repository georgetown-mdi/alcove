import { describe, expect, test, vi } from "vitest";

import {
  DEFAULT_LINKAGE_RULE_SET,
  getDefaultLinkageTerms,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  matchedFieldEntry,
  matchedFieldsWithColumns,
  summarizeInvitation,
  TRANSFORM_FUNCTION_GLOSSARY,
  withholdsAcceptorAssociationTable,
  withholdsInviterAssociationTable,
} from "../../src/consent/invitationSummary.ts";
import {
  disclosedColumnNames,
  inferMetadata,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import {
  assertDeduplicateImplemented,
  DEDUPLICATE_IMPLEMENTED_BY_STRATEGY,
  MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY,
  withholdsSenderAssociationTable,
} from "@alcove/linkage-terms/linkageTermsPolicy";
import { resolveLinkageCardinality } from "../../src/exchange.ts";
import { termsDeclareCandidateSet } from "@alcove/linkage-terms/fanOutFunctions";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { assertPayloadSendDisclosed } from "../../src/payloadExchange.ts";
import { resolveRole } from "../../src/protocolSetup.ts";
import {
  parseLinkageTerms,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { declaredTransformParamType } from "@alcove/linkage-terms/transformParamTypes";
import { camelizeKeys } from "@alcove/document-schema/camelizeKeys";
import { runPipeline } from "@alcove/standardization/standardization";
import {
  DISPLAY_TRUNCATION_MARKER,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import { DATE_COLLAPSE_PROBES } from "@alcove/standardization/linkageSatisfiability";

import type { ConnectionEndpoint } from "../../src/config/invitation.ts";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type {
  LinkageField,
  LinkageStrategy,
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

describe("the consent summary's legal agreement", () => {
  const terms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );

  test("leaves an omitted purpose and expiry undefined, never a value", () => {
    const summary = summarizeInvitation({
      linkageTerms: { ...terms, legalAgreement: { reference: "MOU-1" } },
    });
    expect(summary.legalAgreement).toEqual({
      reference: "MOU-1",
      purpose: undefined,
      expirationDate: undefined,
    });
  });

  test("keeps a stated purpose and expiry", () => {
    const summary = summarizeInvitation({
      linkageTerms: {
        ...terms,
        legalAgreement: {
          reference: "MOU-1",
          purpose: "Program evaluation",
          expirationDate: "2030-01-01",
        },
      },
    });
    expect(summary.legalAgreement).toEqual({
      reference: "MOU-1",
      purpose: "Program evaluation",
      expirationDate: "2030-01-01",
    });
  });
});

describe("the consent summary's payload block", () => {
  test("derives the received set from the payload.send a mint states", () => {
    // A mint states payload.send from the metadata the wire transmits on, so
    // the displayed set equals the transmitted set over one metadata.
    const metadata = DISCLOSING_METADATA;
    const terms = termsStatingDeclaredPayloadSend(
      getDefaultLinkageTerms("Inviter", metadata),
      metadata,
    );
    const summary = summarizeInvitation({ linkageTerms: terms });
    expect(summary.payload).toMatchObject({
      send: disclosedColumnNames(metadata),
      sendDeclared: true,
    });
  });

  test("shows no received columns when nothing is declared", () => {
    const terms = getDefaultLinkageTerms(
      "Inviter",
      inferMetadata(LINKAGE_ONLY_COLUMNS, []),
    );
    const summary = summarizeInvitation({ linkageTerms: terms });
    expect(summary.payload).toBeUndefined();
  });

  test("shows an empty payload.send as a declared 'receive nothing'", () => {
    // An empty send is the strict "receive nothing" the acceptance mirrors
    // into its own payload.receive, NOT the lazy case -- so the section is
    // rendered with an empty, DECLARED send (the renderer shows "(none)"),
    // distinct from an absent send, which suppresses the section.
    const terms = getDefaultLinkageTerms(
      "Inviter",
      inferMetadata(LINKAGE_ONLY_COLUMNS, []),
    );
    const summary = summarizeInvitation({
      linkageTerms: { ...terms, payload: { send: [] } },
    });
    expect(summary.payload).toEqual({
      send: [],
      sendDeclared: true,
      receive: [],
      receiveDeclared: false,
    });
  });

  test("shows no send set at all when this party is entitled to no result", () => {
    // `runExchange` builds a party's payload only where the partner is
    // entitled to one, so no column crosses here whatever the send states: the
    // summary states no arriving set rather than one a surface would count
    // beside its own "you receive no result" line.
    const metadata = DISCLOSING_METADATA;
    expect(disclosedColumnNames(metadata).length).toBeGreaterThan(0);
    const terms = getDefaultLinkageTerms("Inviter", metadata);
    const summary = summarizeInvitation({
      linkageTerms: {
        ...terms,
        output: { expectsOutput: true, shareWithPartner: false },
        payload: { send: [{ name: "notes" }] },
      },
    });
    expect(summary.inviterSharesResult).toBe(false);
    expect(summary.payload).toBeUndefined();
  });

  test("shows an authored empty payload.receive as a declared request", () => {
    // The receive-side mirror of the declared-empty send case above: an
    // authored `payload.receive: []` is the strict "the acceptor sends
    // nothing" assertion, distinct from an absent receive (lazy). It must
    // show as a DECLARED receive (receiveDeclared true, receive empty -> the
    // renderer shows "(none)") so a consent surface does not collapse it
    // with the lazy case.
    const terms = getDefaultLinkageTerms(
      "Inviter",
      inferMetadata(LINKAGE_ONLY_COLUMNS, []),
    );
    const summary = summarizeInvitation({
      linkageTerms: { ...terms, payload: { receive: [] } },
    });
    expect(summary.payload).toEqual({
      send: [],
      sendDeclared: false,
      receive: [],
      receiveDeclared: true,
    });
  });
});

describe("the consent summary's retain disclosure", () => {
  const terms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );
  const SPLIT_ENDPOINT: ConnectionEndpoint = {
    channel: "filedrop",
    inboundPath: "/mnt/share/in",
    outboundPath: "/mnt/share/out",
  };
  const SHARED_ENDPOINT: ConnectionEndpoint = {
    channel: "filedrop",
    path: "/mnt/share",
  };

  test("states retention where the token declares it", () => {
    expect(
      summarizeInvitation({ linkageTerms: terms, inviterRetainsFiles: true })
        .disclosesRetainedFiles,
    ).toBe(true);
  });

  // The second ground, and the gap it closes: a split-directory endpoint seeds
  // the accepting side into retain mode whatever the token declares (a split
  // connection cannot be configured without it), so a display reading only the
  // declaration would leave that party consenting to a permanent transcript with
  // nothing said. Alcove's own mints do not produce this pair, but a foreign or
  // older token can, and the shape is decidable right here at display time.
  test("states retention for a split-directory endpoint that declares nothing", () => {
    expect(
      summarizeInvitation({
        linkageTerms: terms,
        connectionEndpoint: SPLIT_ENDPOINT,
      }).disclosesRetainedFiles,
    ).toBe(true);
  });

  // The shape test is the seeding's own predicate, so it must not widen to "has
  // an endpoint": a single shared directory seeds no options at all, and its
  // acceptor sets its own mode.
  test("states nothing for a shared-directory endpoint that declares nothing", () => {
    expect(
      summarizeInvitation({
        linkageTerms: terms,
        connectionEndpoint: SHARED_ENDPOINT,
      }).disclosesRetainedFiles,
    ).toBe(false);
  });

  // The narrowing that keeps a renderer off the claim no surface may make. The
  // token's field is three-valued -- declared retain, declared delete, nothing
  // declared -- and the last two are alike here on purpose: neither is a promise
  // that the exchange cleans up after itself (a run killed outright, or one that
  // fails after the handshake, leaves files behind in either mode), so a surface
  // reading this flag cannot word one.
  test.each([
    { case: "an explicit false", source: { inviterRetainsFiles: false } },
    { case: "an absent declaration", source: {} },
    {
      case: "a webrtc endpoint, which has no retain mode",
      source: {
        connectionEndpoint: {
          channel: "webrtc",
          host: "peer.example",
        } as ConnectionEndpoint,
      },
    },
  ])("discloses no retention for $case", ({ source }) => {
    expect(
      summarizeInvitation({ linkageTerms: terms, ...source })
        .disclosesRetainedFiles,
    ).toBe(false);
  });

  // A declared delete mode does not cancel the shape: the acceptor is still
  // seeded into retain mode by the split pair, so the line it is shown states
  // the mode its own run would be in. Through decode this pair can no longer
  // arrive -- the token schema's refusal is pinned by invitation.test.ts's
  // retain-declaration cases -- but summarizeInvitation also renders non-token
  // sources, such as the inviter's own pre-mint preview, so the branch stays
  // live rather than dead.
  test("a split endpoint states retention even against a declared false", () => {
    expect(
      summarizeInvitation({
        linkageTerms: terms,
        connectionEndpoint: SPLIT_ENDPOINT,
        inviterRetainsFiles: false,
      }).disclosesRetainedFiles,
    ).toBe(true);
  });
});

describe("the consent summary's fan-out register", () => {
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);
  const fanOutTerms = {
    ...baseTerms,
    linkageKeys: [
      {
        name: "last name",
        elements: [
          {
            field: "last_name",
            transform: [{ function: "split_on", params: { delimiter: " " } }],
          },
        ],
      },
    ],
  };

  test.each(["cascade", "single-pass"] as const)(
    "a fan-out element under %s is marked as matching on several values",
    (linkageStrategy) => {
      // Both strategies match on every candidate the element realizes, so the
      // header marker names that breadth under either. The two flags beside it
      // are what selects the consent fact each surface renders.
      const summary = summarizeInvitation({
        linkageTerms: { ...fanOutTerms, linkageStrategy },
      });
      expect(summary.linkageKeys[0].headerFields).toEqual([
        "last name (multiple)",
      ]);
      expect(summary.fansOut).toBe(true);
      expect(summary.fanOutApplied).toBe(true);
    },
  );

  test.each(["cascade", "single-pass"] as const)(
    "the same element under the count-only algorithm (%s) is marked as matching on several values, and selects the count-only line",
    (linkageStrategy) => {
      // A count-only round counts over the element's candidates, so the
      // header names the same breadth, and the count-only flag selects the
      // tier's own line in place of the `psi` fan-out fact.
      const summary = summarizeInvitation({
        linkageTerms: { ...fanOutTerms, algorithm: "psi-c", linkageStrategy },
      });
      expect(summary.linkageKeys[0].headerFields).toEqual([
        "last name (multiple)",
      ]);
      expect(summary.fansOut).toBe(true);
      expect(summary.fanOutApplied).toBe(true);
      expect(summary.countOnlyCandidateSets).toBe(true);
    },
  );

  const swapKeys = [
    {
      name: "name",
      elements: [{ field: "first_name" }, { field: "last_name" }],
      swap: ["first_name", "last_name"] as [string, string],
    },
  ];

  test.each(["cascade", "single-pass"] as const)(
    "a swapped key order under %s is marked as applied",
    (linkageStrategy) => {
      // Both parties sort the pair into one value, which every strategy
      // matches, so the surfaces state the either-order match the run
      // performs with nothing qualifying it.
      const summary = summarizeInvitation({
        linkageTerms: { ...baseTerms, linkageKeys: swapKeys, linkageStrategy },
      });
      expect(summary.linkageKeys[0].hasSwap).toBe(true);
      expect(summary.linkageKeys[0].swapHeaderMarker).toBe(
        "(matched in either order)",
      );
    },
  );

  test("the same swap under the count-only algorithm is marked as applied, and selects no count-only line", () => {
    // A count-only round counts over the sorted value, so the surfaces state
    // the either-order match the run performs. A swap builds one value per
    // record, so it declares no candidate set for a count-only line to state.
    const summary = summarizeInvitation({
      linkageTerms: {
        ...baseTerms,
        linkageKeys: swapKeys,
        algorithm: "psi-c",
        linkageStrategy: "cascade",
      },
    });
    expect(summary.linkageKeys[0].hasSwap).toBe(true);
    expect(summary.linkageKeys[0].swapHeaderMarker).toBe(
      "(matched in either order)",
    );
    expect(summary.fanOutApplied).toBe(true);
    expect(summary.fansOut).toBe(false);
    expect(summary.countOnlyCandidateSets).toBe(false);
  });

  test("count-only terms declaring no candidate set select no count-only candidate line", () => {
    const summary = summarizeInvitation({
      linkageTerms: {
        ...baseTerms,
        linkageKeys: [
          {
            name: "name",
            elements: [{ field: "first_name" }, { field: "last_name" }],
          },
        ],
        algorithm: "psi-c",
      },
    });
    expect(summary.countOnlyCandidateSets).toBe(false);
  });

  test("terms declaring no fan-out are in neither register", () => {
    const summary = summarizeInvitation({
      linkageTerms: {
        ...baseTerms,
        linkageKeys: baseTerms.linkageKeys.filter(
          (key) => !key.name.includes("split("),
        ),
        linkageStrategy: "single-pass",
      },
    });
    expect(summary.fansOut).toBe(false);
  });

  test("the deduplicate register holds the strategy's own verdict on the term", () => {
    // The applied flag is the strategy's verdict on the term -- the signal a
    // surface reads to withhold what a deduplicating run discloses for an
    // invitation acceptance would refuse outright. Both shipped strategies
    // match one, so both show the disclosure; the withheld direction is
    // driven over the whole verdict table by the test below.
    const applied = (linkageStrategy: "cascade" | "single-pass"): boolean =>
      summarizeInvitation({
        linkageTerms: { ...baseTerms, deduplicate: true, linkageStrategy },
      }).deduplicateApplied;
    expect(applied("cascade")).toBe(true);
    expect(applied("single-pass")).toBe(true);
  });

  test("the applied flag and the acceptance refusal agree on every strategy", () => {
    // The two read one verdict, and the whole table is driven so neither can be
    // left behind: were the flag restated as its own expression, retiring the
    // refusal for a strategy would leave the copy wrongly withheld for it, and
    // each side's own tests would keep passing.
    for (const strategy of Object.keys(
      DEDUPLICATE_IMPLEMENTED_BY_STRATEGY,
    ) as LinkageStrategy[]) {
      const terms = {
        ...baseTerms,
        deduplicate: true,
        linkageStrategy: strategy,
      };
      const refuses = ((): boolean => {
        try {
          assertDeduplicateImplemented(terms);
          return false;
        } catch {
          return true;
        }
      })();
      expect(
        summarizeInvitation({ linkageTerms: terms }).deduplicateApplied,
      ).toBe(!refuses);
    }
  });

  test("the glossary line for the splitting step describes what it does to matching", () => {
    // The line an acceptor reads beside the step, which must state the widening
    // rather than a refusal that no longer covers every strategy.
    expect(TRANSFORM_FUNCTION_GLOSSARY.split_on).toMatch(
      /each able to match independently/,
    );
    expect(TRANSFORM_FUNCTION_GLOSSARY.split_on).not.toMatch(/refuses/);
  });
});

describe("the consent summary's refused-pair register", () => {
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);
  const fanOutKeys = [
    {
      name: "last name",
      elements: [
        {
          field: "last_name",
          transform: [{ function: "split_on", params: { delimiter: " " } }],
        },
      ],
    },
  ];

  // Whether an acceptance declaring this party's own `deduplicate` is refused,
  // driven through the boundary the accept action itself runs rather than
  // through a second reading of the terms.
  const acceptRefuses = (
    terms: LinkageTerms,
    deduplicate: boolean,
  ): boolean => {
    try {
      deriveAcceptedLinkageTerms(terms, "Acceptor", deduplicate);
      return false;
    } catch {
      return true;
    }
  };

  test("states the refusal where the invitation holds both halves of the pair", () => {
    // The seat reads this before the operator sets the one value the
    // invitation does not hold, so the flag and the accept's own verdict on
    // that value are driven together. Both shipped strategies pair the
    // both-sided cardinality, so the strategy that stands in the way is one
    // driven to refuse it rather than one this build ships.
    const terms = {
      ...baseTerms,
      deduplicate: true,
      linkageStrategy: "single-pass" as const,
      linkageKeys: fanOutKeys,
    };
    const shipped = MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"];
    MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"] = false;
    try {
      expect(
        summarizeInvitation({ linkageTerms: terms }).acceptorDeduplicateRefused,
      ).toBe(true);
      expect(acceptRefuses(terms, true)).toBe(true);
      expect(acceptRefuses(terms, false)).toBe(false);
    } finally {
      MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"] = shipped;
    }
    // With the shipped verdict the same invitation is one the accept takes.
    expect(
      summarizeInvitation({ linkageTerms: terms }).acceptorDeduplicateRefused,
    ).toBe(false);
    expect(acceptRefuses(terms, true)).toBe(false);
  });

  test("withholds it where the inviting party declares no deduplicate", () => {
    // Half the pair is the invitation's own: the strategy alone leaves this
    // party's value free, and stating a refusal for it would name one the
    // accept does not make.
    const terms = {
      ...baseTerms,
      linkageStrategy: "single-pass" as const,
      linkageKeys: fanOutKeys,
    };
    expect(
      summarizeInvitation({ linkageTerms: terms }).acceptorDeduplicateRefused,
    ).toBe(false);
    expect(acceptRefuses(terms, true)).toBe(false);
  });

  test("withholds it where the cascade pairs the candidate set both parties widen", () => {
    // The other half: the cascade resolves many-to-many over the two parties'
    // candidate sets, so a deduplicating invitation whose key splits a value
    // is one the accept takes (docs/spec/DEDUPLICATING_MATCHES.md, The `many-to-many`
    // entity closure).
    const terms = {
      ...baseTerms,
      deduplicate: true,
      linkageKeys: fanOutKeys,
    };
    expect(
      summarizeInvitation({ linkageTerms: terms }).acceptorDeduplicateRefused,
    ).toBe(false);
    expect(acceptRefuses(terms, true)).toBe(false);
  });

  test("equals the accept boundary's verdict over every combination", () => {
    // The fact and the boundary read one predicate, so the register cannot
    // drift from what an acceptance declaring this party's own side meets.
    const keyShapes: Array<[string, LinkageTerms["linkageKeys"]]> = [
      [
        "one value per record",
        [{ name: "last name", elements: [{ field: "last_name" }] }],
      ],
      ["a candidate set", fanOutKeys],
    ];
    for (const linkageStrategy of ["cascade", "single-pass"] as const)
      for (const [keyShape, linkageKeys] of keyShapes)
        for (const deduplicate of [false, true]) {
          const terms = {
            ...baseTerms,
            linkageStrategy,
            linkageKeys,
            deduplicate,
          };
          const combination = { linkageStrategy, keyShape, deduplicate };
          expect({
            ...combination,
            refused: summarizeInvitation({ linkageTerms: terms })
              .acceptorDeduplicateRefused,
          }).toEqual({ ...combination, refused: acceptRefuses(terms, true) });
        }
  });
});

describe("the consent summary's chained-grouping register", () => {
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);
  const plainKeys = [
    { name: "last name", elements: [{ field: "last_name" }] },
  ] satisfies LinkageTerms["linkageKeys"];
  /** Both parties receive the result, the shape the defaults declare. */
  const SHARED_RESULT: Output = { expectsOutput: true, shareWithPartner: true };
  /** The inviting party keeps the result, leaving the other party none. */
  const SOLE_RECEIVER: Output = {
    expectsOutput: true,
    shareWithPartner: false,
  };
  /** Neither party is entitled to a result. */
  const NO_RECEIVER: Output = { expectsOutput: false, shareWithPartner: false };
  // One key per producer of a candidate set, since the fan-out flag beside
  // this register reads only the first of the two.
  const candidateSetKeys: Array<[string, LinkageTerms["linkageKeys"]]> = [
    [
      "a split value",
      [
        {
          name: "last name",
          elements: [
            {
              field: "last_name",
              transform: [{ function: "split_on", params: { delimiter: " " } }],
            },
          ],
        },
      ],
    ],
    [
      "an approximate comparison",
      [
        {
          name: "last name",
          elements: [
            {
              field: "last_name",
              generateFuzzyComparisons: "edit_distances" as const,
            },
          ],
        },
      ],
    ],
  ];

  test.each(candidateSetKeys)(
    "states the grouping for %s under a deduplicating cascade",
    (_shape, linkageKeys) => {
      // Every producer reaches the same pairing, so the sentence follows the
      // candidate set rather than the one producer a header marker names.
      const summary = summarizeInvitation({
        linkageTerms: { ...baseTerms, deduplicate: true, linkageKeys },
      });
      expect(summary.candidateSetChainsGrouping).toBe(true);
    },
  );

  test("states it for the shipped default keys, which split a last name", () => {
    // The combination an operator reaches with no key authoring at all: the
    // built-in rule set's split and fuzzy keys are candidate sets, so
    // a both-sided deduplicate over the defaults chains groups, and the split
    // puts them in the fan-out register too.
    const summary = summarizeInvitation({
      linkageTerms: { ...baseTerms, deduplicate: true },
    });
    expect(termsDeclareCandidateSet(baseTerms)).toBe(true);
    expect(summary.fansOut).toBe(true);
    expect(summary.candidateSetChainsGrouping).toBe(true);
  });

  test("withholds it where no key expands a value", () => {
    expect(
      summarizeInvitation({
        linkageTerms: {
          ...baseTerms,
          deduplicate: true,
          linkageKeys: plainKeys,
        },
      }).candidateSetChainsGrouping,
    ).toBe(false);
  });

  test("withholds it for a swapped key order, which builds one value per record", () => {
    expect(
      summarizeInvitation({
        linkageTerms: {
          ...baseTerms,
          deduplicate: true,
          linkageKeys: [
            {
              name: "name",
              elements: [{ field: "first_name" }, { field: "last_name" }],
              swap: ["first_name", "last_name"],
            },
          ],
        },
      }).candidateSetChainsGrouping,
    ).toBe(false);
  });

  test("withholds it where these terms declare no deduplicate", () => {
    // Half the pair is these terms' own, and a candidate set alone groups
    // nothing: what the fan-out register states there is the pairing count.
    for (const [, linkageKeys] of candidateSetKeys)
      expect(
        summarizeInvitation({ linkageTerms: { ...baseTerms, linkageKeys } })
          .candidateSetChainsGrouping,
      ).toBe(false);
  });

  test("withholds it where the pair the other side completes is refused", () => {
    // A strategy pairing no both-sided cardinality makes the grouping this
    // states one the exchange refuses rather than runs. Both shipped entries
    // pair it, so the verdict is driven the other way to show the withhold.
    const shipped = MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"];
    MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"] = false;
    try {
      for (const [, linkageKeys] of candidateSetKeys)
        expect(
          summarizeInvitation({
            linkageTerms: {
              ...baseTerms,
              deduplicate: true,
              linkageStrategy: "single-pass",
              linkageKeys,
            },
          }).candidateSetChainsGrouping,
        ).toBe(false);
    } finally {
      MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY["single-pass"] = shipped;
    }
  });

  test("states it under single-pass, which pairs the both-sided cardinality", () => {
    // The strategy decides how the grouping is resolved, not whether it
    // happens: a deduplicating invitation whose key widens a round chains the
    // same grouping under either strategy.
    for (const [, linkageKeys] of candidateSetKeys)
      expect(
        summarizeInvitation({
          linkageTerms: {
            ...baseTerms,
            deduplicate: true,
            linkageStrategy: "single-pass",
            linkageKeys,
          },
        }).candidateSetChainsGrouping,
      ).toBe(true);
  });

  test("withholds it under the count-only algorithm, which refuses deduplicate", () => {
    // The terms are refused before the exchange runs, so no grouping of any
    // shape happens and stating one would describe a run that does not occur.
    for (const [, linkageKeys] of candidateSetKeys)
      expect(
        summarizeInvitation({
          linkageTerms: {
            ...baseTerms,
            deduplicate: true,
            algorithm: "psi-c",
            linkageKeys,
          },
        }).candidateSetChainsGrouping,
      ).toBe(false);
  });

  test("withholds it where the invitation leaves the other party no side to set", () => {
    // The finding's shape: the inviting party keeps the result, so the
    // accepting party mirrors to no entitlement and the schema takes no
    // `deduplicate` from it. The pair the sentence rests on is one that party
    // can never complete, so stating the grouping would state a disclosure
    // this exchange cannot make.
    const terms = {
      ...baseTerms,
      deduplicate: true,
      output: SOLE_RECEIVER,
    };
    expect(termsDeclareCandidateSet(terms)).toBe(true);
    expect(summarizeInvitation({ linkageTerms: terms })).toMatchObject({
      acceptorDeduplicateRefused: false,
      candidateSetChainsGrouping: false,
    });
  });

  test("holds exactly where the run pairs a candidate set both parties widen", () => {
    // Driven over the whole combination table against core's own predicates,
    // so the register cannot drift from the run: the accept boundary takes the
    // both-sided pair -- these terms' own `deduplicate` beside the value the
    // other party sets -- and the terms declare a candidate set. The output
    // axis is what separates a pair the other party can complete from one it
    // cannot, so it is driven beside the strategy and the algorithm.
    const keyShapes: Array<[string, LinkageTerms["linkageKeys"]]> = [
      ["one value per record", plainKeys],
      ...candidateSetKeys,
    ];
    const outputShapes: Array<[string, Output]> = [
      ["both parties receive the result", SHARED_RESULT],
      ["the inviting party is the sole receiver", SOLE_RECEIVER],
      ["neither party receives a result", NO_RECEIVER],
    ];
    for (const algorithm of ["psi", "psi-c"] as const)
      for (const linkageStrategy of ["cascade", "single-pass"] as const)
        for (const [keyShape, linkageKeys] of keyShapes)
          for (const [outputShape, output] of outputShapes)
            for (const deduplicate of [false, true]) {
              const terms = {
                ...baseTerms,
                algorithm,
                linkageStrategy,
                linkageKeys,
                output,
                deduplicate,
              };
              const summary = summarizeInvitation({ linkageTerms: terms });
              const acceptTakesBothSidedPair =
                deduplicate &&
                ((): boolean => {
                  try {
                    deriveAcceptedLinkageTerms(terms, "Acceptor", true);
                    return true;
                  } catch {
                    return false;
                  }
                })();
              const combination = {
                algorithm,
                linkageStrategy,
                keyShape,
                outputShape,
                deduplicate,
              };
              expect({
                ...combination,
                chains: summary.candidateSetChainsGrouping,
              }).toEqual({
                ...combination,
                chains:
                  acceptTakesBothSidedPair && termsDeclareCandidateSet(terms),
              });
            }
  });
});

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

  // Every case below reads the summary field the surfaces select on, and
  // holds the predicate behind it to the same answer, so a summary that
  // stopped stating the resolution fails here rather than at a renderer.
  const withheld = (overrides: Partial<LinkageTerms>): boolean => {
    const terms = { ...WITHHOLDING_TERMS, ...overrides };
    const carried = summarizeInvitation({
      linkageTerms: terms,
    }).acceptorTableWithheld;
    expect(carried).toBe(withholdsAcceptorAssociationTable(terms));
    return carried;
  };

  test("holds the verdict for the one combination the exchange closes", () => {
    expect(withheld({})).toBe(true);
  });

  test("drops it under cascade, whose rounds reveal the grouping either way", () => {
    // The strategy axis. A cascade has no frame to suppress: each round names
    // the matched positions as it goes, so what the accepting party's operator
    // is shown is the client's choice however the rest of the document reads.
    expect(withheld({ linkageStrategy: "cascade" })).toBe(false);
  });

  test("drops it where the accepting party is entitled to the result", () => {
    // The entitlement axis. A party that receives the result is handed the
    // table, and is on no rule's withheld side.
    expect(
      withheld({ output: { expectsOutput: true, shareWithPartner: true } }),
    ).toBe(false);
  });

  test("drops it where neither party is entitled to the result", () => {
    // The other half of the entitlement axis, and the one a reading that
    // checked only the accepting party's own side would get wrong. With
    // nobody entitled, role resolution falls to its work-minimizing branch,
    // which can seat the accepting party as the RECEIVER and hand it the
    // whole table. The pair is refused at the terms exchange rather than at
    // acceptance, so the surfaces render for it and must claim nothing.
    expect(
      withheld({ output: { expectsOutput: false, shareWithPartner: false } }),
    ).toBe(false);
  });

  test("drops it where the invitation asks the accepting party for columns", () => {
    // The payload axis. A party that transmits a column reads its own matched
    // rows to build that payload, so its half is returned as before.
    expect(
      withheld({
        payload: { send: [], receive: [{ name: "program_outcome" }] },
      }),
    ).toBe(false);
  });

  test("drops it where the request is left lazy rather than declared empty", () => {
    // An absent `payload.receive` mirrors to an absent acceptor `send`, which
    // binds that party's disclosure to nothing, so the run may reach the
    // linkage with a payload-disclosing helper. Both ways of leaving it absent.
    expect(withheld({ payload: { send: [] } })).toBe(false);
    expect(withheld({ payload: undefined })).toBe(false);
  });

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

  test("drops it for a document no acceptance can reach", () => {
    // The invitation keeps the result and also declares a column to send. The
    // accepting party mirrors to no entitlement and to a `receive` it may not
    // hold, so acceptance stops rather than any run following; the verdict
    // follows that refusal instead of describing the run.
    const alsoSendsAColumn = {
      send: [{ name: "program_outcome" }],
      receive: [],
    };
    expect(() =>
      deriveAcceptedLinkageTerms(
        { ...WITHHOLDING_TERMS, payload: alsoSendsAColumn },
        "Acceptor",
      ),
    ).toThrow(/cannot be accepted unchanged/);
    expect(withheld({ payload: alsoSendsAColumn })).toBe(false);
  });

  test("takes the verdict from the protocol's rule rather than a copy", async () => {
    // The delegation the enforced basis rests on: the verdict is asked of
    // withholdsSenderAssociationTable rather than restated here. Standing that
    // rule on its head over one unchanged document is what a restated copy
    // cannot follow, so a rule that grows a condition moves this predicate
    // with it.
    for (const ruleWithholds of [true, false]) {
      const asked: [boolean, boolean][] = [];
      vi.resetModules();
      vi.doMock("@alcove/linkage-terms/linkageTermsPolicy", async () => ({
        ...(await vi.importActual<
          typeof import("@alcove/linkage-terms/linkageTermsPolicy")
        >("@alcove/linkage-terms/linkageTermsPolicy")),
        withholdsSenderAssociationTable: (
          senderExpectsOutput: boolean,
          senderDisclosesPayload: boolean,
        ) => {
          asked.push([senderExpectsOutput, senderDisclosesPayload]);
          return ruleWithholds;
        },
      }));
      const { withholdsAcceptorAssociationTable: overTheMockedRule } =
        await import("../../src/consent/invitationSummary.ts");
      expect(overTheMockedRule(WITHHOLDING_TERMS)).toBe(ruleWithholds);
      // Asked with the state that run holds: the accepting party is entitled
      // to nothing and discloses nothing.
      expect(asked).toEqual([[false, false]]);
    }
    vi.doUnmock("@alcove/linkage-terms/linkageTermsPolicy");
    vi.resetModules();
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

  const withheld = (overrides: Partial<LinkageTerms>): boolean => {
    const terms = { ...WITHHOLDING_TERMS, ...overrides };
    const carried = summarizeInvitation({
      linkageTerms: terms,
    }).inviterTableWithheld;
    expect(carried).toBe(withholdsInviterAssociationTable(terms));
    return carried;
  };

  test("holds the verdict for the combination the exchange closes", () => {
    expect(withheld({})).toBe(true);
  });

  test("drops it under cascade, whose rounds reveal the grouping either way", () => {
    expect(withheld({ linkageStrategy: "cascade" })).toBe(false);
  });

  test("drops it where the inviting party is entitled to the result", () => {
    expect(
      withheld({ output: { expectsOutput: true, shareWithPartner: true } }),
    ).toBe(false);
  });

  test("drops it where neither party is entitled to the result", () => {
    // Role resolution falls to its work-minimizing branch with nobody
    // entitled, which can seat the inviting party as the receiver and hand it
    // the whole table, so the surfaces must claim nothing.
    expect(
      withheld({ output: { expectsOutput: false, shareWithPartner: false } }),
    ).toBe(false);
  });

  test("drops it where the invitation declares a column of its own to send", () => {
    expect(
      withheld({
        payload: { send: [{ name: "program_outcome" }], receive: [] },
      }),
    ).toBe(false);
  });

  test("drops it where the send is left lazy rather than declared empty", () => {
    // An absent `send` binds the inviting party's own disclosure to nothing,
    // so the run may reach the linkage with a payload-disclosing helper.
    expect(withheld({ payload: { receive: [] } })).toBe(false);
    expect(withheld({ payload: undefined })).toBe(false);
  });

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

describe("the consent summary's street number field", () => {
  const baseTerms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );
  // The field's name is partner free text the summary never shows, so it is
  // named here as an address column would be.
  const summary = summarizeInvitation({
    linkageTerms: {
      ...baseTerms,
      linkageFields: [
        ...baseTerms.linkageFields,
        { name: "address_line", type: "street_number" },
      ],
      linkageKeys: [
        {
          name: "LN+FN+DOB+street number",
          elements: [
            { field: "last_name" },
            { field: "first_name" },
            { field: "date_of_birth" },
            { field: "address_line" },
          ],
        },
      ],
    },
  });

  test("names the field in plain words in the field list", () => {
    expect(summary.linkageFields.map((field) => field.label)).toContain(
      "Street number",
    );
  });

  test("names the field in plain words in the key's one-line summary", () => {
    expect(summary.linkageKeys[0].headerFields).toEqual([
      "last name",
      "first name",
      "date of birth",
      "street number",
    ]);
  });
});

describe("the consent summary's fields read by a key condition", () => {
  const fields: LinkageTerms["linkageFields"] = [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
    { name: "ssn4", type: "ssn4" },
    { name: "dob", type: "date_of_birth" },
  ];
  const conditionedKey = {
    name: "FN + LN + SSN4",
    elements: [
      { field: "first_name" },
      { field: "last_name" },
      { field: "ssn4" },
    ],
    condition: { missingField: "dob" },
  };
  const termsOf = (linkageKeys: LinkageTerms["linkageKeys"]): LinkageTerms => ({
    ...getDefaultLinkageTerms(
      "Inviter",
      inferMetadata(LINKAGE_ONLY_COLUMNS, []),
    ),
    linkageFields: fields,
    linkageKeys,
  });
  const summaryOf = (linkageKeys: LinkageTerms["linkageKeys"]) =>
    summarizeInvitation({ linkageTerms: termsOf(linkageKeys) });

  test("lists a field only a condition reads, marked as read only for whether it is present", () => {
    const summary = summaryOf([conditionedKey]);
    const marked = "date of birth (only whether it is present)";
    expect(summary.matchedFields).toEqual([
      "first name",
      "last name",
      "SSN (last 4)",
      marked,
    ]);
    expect(summary.linkageKeys[0].headerFields).toEqual([
      "first name",
      "last name",
      "SSN (last 4)",
      marked,
    ]);
  });

  test("lists a field another key matches on once, unmarked", () => {
    const summary = summaryOf([
      {
        name: "SSN4 + LN + DOB",
        elements: [{ field: "ssn4" }, { field: "last_name" }, { field: "dob" }],
      },
      conditionedKey,
    ]);
    expect(summary.matchedFields).toEqual([
      "SSN (last 4)",
      "last name",
      "date of birth",
      "first name",
    ]);
    expect(summary.linkageKeys[1].headerFields.at(-1)).toBe(
      "date of birth (only whether it is present)",
    );
  });

  test("states one key's condition in a line of its own, as the key does", () => {
    const summary = summaryOf([conditionedKey]);
    expect(summary.conditionLines).toEqual([
      {
        keyNames: ["FN + LN + SSN4"],
        statement: summary.linkageKeys[0].condition,
      },
    ]);
  });

  test("states a condition line whole around the longest field name it shows", () => {
    const summary = summaryOf([
      { ...conditionedKey, condition: { missingField: "x".repeat(4096) } },
    ]);
    const statement = summary.linkageKeys[0].condition ?? "";
    expect(statement).toMatch(/^Matches only where one of the two records /);
    expect(statement).toContain(
      "Your partner also learns how many of your records not yet matched " +
        "have no valid x",
    );
    expect(statement.endsWith(`x${DISPLAY_TRUNCATION_MARKER}.`)).toBe(true);
    expect(summary.conditionLines[0].statement).toBe(statement);
  });

  test("names keys sharing a condition in one line, skipping a key with none", () => {
    const summary = summaryOf([
      conditionedKey,
      {
        name: "SSN4 + LN + DOB",
        elements: [{ field: "ssn4" }, { field: "last_name" }, { field: "dob" }],
      },
      { ...conditionedKey, name: "FN + LN" },
    ]);
    expect(summary.conditionLines).toHaveLength(1);
    expect(summary.conditionLines[0].keyNames).toEqual([
      "FN + LN + SSN4",
      "FN + LN",
    ]);
    expect(summary.conditionLines[0].statement).toMatch(
      /^Each matches only where .* A match through one of these keys /,
    );
  });

  test("gives the entries a surface names columns in the same marker", () => {
    expect(
      matchedFieldsWithColumns(
        termsOf([conditionedKey]),
        new Map([["dob", "birth"]]),
      ).map((entry) =>
        matchedFieldEntry(
          entry,
          entry.columns.map((column) => sanitizeForDisplay(column)),
        ),
      ),
    ).toEqual([
      "first name",
      "last name",
      "SSN (last 4)",
      "date of birth (birth; only whether it is present)",
    ]);
  });
});

describe("the consent summary's street name, unit and city fields", () => {
  const baseTerms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );
  // Each field's name is partner free text the summary never shows.
  const summary = summarizeInvitation({
    linkageTerms: {
      ...baseTerms,
      linkageFields: [
        ...baseTerms.linkageFields,
        { name: "road", type: "street_name" },
        { name: "apt_line", type: "unit" },
        { name: "town", type: "city" },
      ],
      linkageKeys: [
        {
          name: "LN+FN+DOB+street name+unit+city",
          elements: [
            { field: "last_name" },
            { field: "first_name" },
            { field: "date_of_birth" },
            { field: "road" },
            { field: "apt_line" },
            { field: "town" },
          ],
        },
      ],
    },
  });

  test("names each field in plain words in the field list", () => {
    const labels = summary.linkageFields.map((field) => field.label);
    expect(labels).toContain("Street name");
    expect(labels).toContain("Apartment or unit number");
    expect(labels).toContain("City");
  });

  test("names each field in plain words in the key's one-line summary", () => {
    expect(summary.linkageKeys[0].headerFields).toEqual([
      "last name",
      "first name",
      "date of birth",
      "street name",
      "unit number",
      "city",
    ]);
  });
});

describe("the consent summary's date-collapse marker", () => {
  const metadata = inferMetadata(LINKAGE_ONLY_COLUMNS, []);
  const baseTerms = getDefaultLinkageTerms("Inviter", metadata);
  const LITERAL_REGION_FORMAT = "ACME-YYYYMMDD";
  // One key over the date field, with whatever transform a case declares.
  const termsWith = (transform: TransformStep[]) => ({
    ...baseTerms,
    linkageKeys: [
      { name: "date", elements: [{ field: "date_of_birth", transform }] },
    ],
  });
  const headerFor = (transform: TransformStep[]) =>
    summarizeInvitation({ linkageTerms: termsWith(transform) }).linkageKeys[0]
      .headerFields;
  const paramsFor = (transform: TransformStep[]) =>
    summarizeInvitation({ linkageTerms: termsWith(transform) }).linkageKeys[0]
      .elements[0].transforms[0].params;
  const parseDate = (outputFormat: string): TransformStep => ({
    function: "parse_date",
    params: { inputFormat: "MM/DD/YYYY", outputFormat },
  });
  const slice = (start: number, length: number): TransformStep => ({
    function: "substring",
    params: { start, length },
  });

  test("a value-preserving step between the parse_date and the slice keeps the collapse", () => {
    // The header reads the whole element, so a step that leaves the window's
    // characters where the layout put them no longer returns the marker to the
    // milder truncation word while every record still lands on "ACME".
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        { function: "to_upper_case" },
        slice(1, 4),
      ]),
    ).toEqual(["date of birth (any date)"]);
    expect(headerFor([parseDate(LITERAL_REGION_FORMAT), slice(1, 4)])).toEqual([
      "date of birth (any date)",
    ]);
  });

  test("a run whose composed window leaves the layout shows no marker at all", () => {
    // The first link reads the literal region and the second slices out of
    // that window, so the element matches no record. "Any date" would claim
    // a match that never happens; "partial" would claim a truncation of a
    // value no record holds. Every step here reads the layout, not the
    // value, so the drop is universal -- the dead-pipeline surface the
    // dead-key advisory speaks for.
    expect(
      headerFor([parseDate(LITERAL_REGION_FORMAT), slice(1, 4), slice(5, 2)]),
    ).toEqual(["date of birth"]);
  });

  test("a value-dependent drop of every probe keeps the wider word", () => {
    // The same all-probes drop with a step whose reach is the data's to
    // decide. The measurement decides nothing there, so the header must
    // not fall to the milder truncation word, and must not claim the
    // element is dead either.
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        {
          function: "filter_regex",
          params: { pattern: "NOTHING-MATCHES-THIS" },
        },
        slice(1, 4),
      ]),
    ).toEqual(["date of birth (any date)"]);
  });

  test("a step the measurement cannot run shows the collapse, not the milder word", () => {
    // A function name the pipeline does not recognize sits between the
    // parse_date and the slice, so the measurement cannot compile the run. The
    // header resolves that unknown breadth UP to "any date" rather than falling
    // to the "pattern replacement"-style milder word the trailing step would
    // otherwise name -- an inviter must not drop the marker by naming one step
    // this build cannot run.
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        { function: "no_such_function" },
        slice(1, 4),
      ]),
    ).toEqual(["date of birth (any date)"]);
  });

  test("a probe inflated past the value ceiling shows any date", () => {
    // The round-2 ceiling evasion: a replace_regex expands the rendered probe past
    // the per-value ceiling, so the measured run returns before it can read the
    // window. Were the header to fall to "pattern replacement" there, an inviter
    // could inflate one probe while every real date still collapsed onto one
    // constant. The marker resolves up to "any date" instead.
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        {
          function: "replace_regex",
          params: { pattern: "ACME", replacement: "X".repeat(5000) },
        },
        slice(1, 4),
      ]),
    ).toEqual(["date of birth (any date)"]);
  });

  test("naming a probe's rendered value does not withdraw the collapse", () => {
    // The probe dates ship in public source, so an inviter can author one step
    // naming exactly what one of them renders to. The header still names the
    // collapse the pipeline delivers for every other date.
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        { function: "null_if", params: { values: ["ACME-19710102"] } },
        slice(1, 4),
      ]),
    ).toEqual(["date of birth (any date)"]);
  });

  test("a filter every probe passes shows any date, though it drops real records", () => {
    // The stated limit of the measurement: it runs only the probe dates, so a
    // filter that keeps exactly those and drops every other date reads as the
    // full collapse.
    const probeRenderings = DATE_COLLAPSE_PROBES.map(
      ({ year, month, day }) => `${year}${month}${day}`,
    );
    const steps = [
      parseDate(LITERAL_REGION_FORMAT),
      {
        function: "filter_regex",
        params: { pattern: `^ACME-(${probeRenderings.join("|")})$` },
      },
      slice(1, 4),
    ];
    const { year, month, day } = DATE_COLLAPSE_PROBES[0];
    expect(runPipeline(`${month}/${day}/${year}`, steps)).toBe("ACME");
    expect(runPipeline("03/04/1985", steps)).toBeNull();
    expect(headerFor(steps)).toEqual(["date of birth (any date)"]);
  });

  test("a rescued dead run names the fallback rather than falling silent", () => {
    // The run drops every date, but the coalesce puts every record back on
    // one constant, so the element is not dead and the accurate marker is
    // the substitution's.
    expect(
      headerFor([
        parseDate(LITERAL_REGION_FORMAT),
        slice(1, 4),
        slice(5, 2),
        { function: "coalesce", params: { default: "UNKNOWN" } },
      ]),
    ).toEqual(["date of birth (fallback)"]);
  });

  test("a zip3 after a parse_date earns the label its substring spelling does", () => {
    // `000MM` renders every date as 000 plus a month, so the first three
    // characters are the constant `000` however the run is written.
    const collapsingFormat = "000MM";
    expect(headerFor([parseDate(collapsingFormat), slice(1, 3)])).toEqual([
      "date of birth (any date)",
    ]);
    expect(
      headerFor([parseDate(collapsingFormat), { function: "zip3" }]),
    ).toEqual(["date of birth (any date)"]);
  });

  test("a zip3 after a parse_date whose leading digits vary is not any date", () => {
    // `DDMM1` renders five digits whose first three change with the date.
    expect(headerFor([parseDate("DDMM1"), { function: "zip3" }])).toEqual([
      "date of birth (partial)",
    ]);
  });

  test("a zip3 that drops every probe date takes the word its substring spelling does", () => {
    const skipsProbeDays: TransformStep = {
      function: "replace_regex",
      params: {
        pattern: "^[0-9]{6}(0[13-9]|1[0-24-9]|2[0-35-9]|30)$",
        replacement: "12345",
      },
    };
    expect(
      headerFor([parseDate("YYYYMMDD"), skipsProbeDays, { function: "zip3" }]),
    ).toEqual(["date of birth (any date)"]);
    expect(
      headerFor([
        parseDate("YYYYMMDD"),
        skipsProbeDays,
        { function: "filter_regex", params: { pattern: "^[0-9]{5}$" } },
        slice(1, 3),
      ]),
    ).toEqual(["date of birth (any date)"]);
    // Eight digits is never a ZIP, so the element matches nothing: no marker.
    expect(headerFor([parseDate("YYYYMMDD"), { function: "zip3" }])).toEqual([
      "date of birth",
    ]);
  });

  test("a plain reformatting keeps no marker", () => {
    // Routine canonicalization between equivalent full layouts, unflagged by
    // design; the slice that reads the date itself is the milder word.
    expect(headerFor([parseDate("YYYY-MM-DD")])).toEqual(["date of birth"]);
    expect(headerFor([parseDate("YYYY-MM-DD"), slice(1, 4)])).toEqual([
      "date of birth (partial)",
    ]);
  });

  test("the outputFormat row survives a params record padded past the display cap", () => {
    // The same party authors the transform a stated limit understates and the
    // params record beside it. Twenty filler entries ahead of the format would
    // push it into the overflow marker were the rows shown in declaration order.
    const filler = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`filler${i}`, `value${i}`]),
    );
    const params = paramsFor([
      {
        function: "parse_date",
        params: {
          ...filler,
          inputFormat: "MM/DD/YYYY",
          outputFormat: LITERAL_REGION_FORMAT,
        },
      },
      slice(1, 4),
    ]);
    expect(params.slice(0, 2)).toEqual([
      "input_format: MM/DD/YYYY",
      `output_format: ${LITERAL_REGION_FORMAT}`,
    ]);
    expect(params[params.length - 1]).toBe("... 6 more");
  });

  test("an over-long value ahead of the outputFormat does not spend its row", () => {
    // The second suppression route: a value long enough to be truncated where it
    // is rendered. Each row is bounded on its own, and the verdict-bearing rows
    // lead, so nothing a partner declares is rendered ahead of the format.
    const params = paramsFor([
      {
        function: "parse_date",
        params: {
          flood: "F".repeat(4000),
          outputFormat: LITERAL_REGION_FORMAT,
        },
      },
      slice(1, 4),
    ]);
    expect(params[0]).toBe(`output_format: ${LITERAL_REGION_FORMAT}`);
    expect(params[1]).toMatch(/^flood: F+\.\.\.\[truncated\]$/);
  });
});

describe("the consent summary's geography elements", () => {
  const baseTerms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );
  const keyFor = (field: LinkageField, transform?: TransformStep[]) =>
    summarizeInvitation({
      linkageTerms: {
        ...baseTerms,
        linkageFields: [...baseTerms.linkageFields, field],
        linkageKeys: [
          {
            name: "geo",
            elements: [
              { field: "last_name" },
              { field: field.name, ...(transform ? { transform } : {}) },
            ],
          },
        ],
      },
    }).linkageKeys[0];

  test("a zip3 element is stated as the first three ZIP digits, partial", () => {
    const key = keyFor({ name: "zip_code", type: "zip_code" }, [
      { function: "zip3" },
    ]);
    expect(key.headerFields).toEqual(["last name", "ZIP (partial)"]);
    expect(key.elements[1].transforms[0].description).toBe(
      "Matches on only the first three digits of a five-digit ZIP code, so ZIP codes in the same area can match; any other value is dropped.",
    );
  });

  test("state and county fields are named by their type", () => {
    expect(keyFor({ name: "state", type: "state" }).headerFields).toEqual([
      "last name",
      "state",
    ]);
    expect(keyFor({ name: "county", type: "county" }).headerFields).toEqual([
      "last name",
      "county",
    ]);
  });

  test("a state_code element states its replacement and no marker", () => {
    const key = keyFor({ name: "state", type: "state" }, [
      { function: "state_code" },
    ]);
    expect(key.headerFields).toEqual(["last name", "state"]);
    expect(key.elements[1].transforms[0].description).toMatch(
      /^Replaces a US state, DC, or territory name with its two-letter postal abbreviation/,
    );
  });

  test("a usps_street_name element states its abbreviation and no marker", () => {
    const key = keyFor({ name: "street_name", type: "street_name" }, [
      { function: "usps_street_name" },
    ]);
    expect(key.headerFields).toEqual(["last name", "street name"]);
    expect(key.elements[1].transforms[0].description).toMatch(
      /^Writes a street name's suffix and directionals in their USPS forms before matching, abbreviating or spelling each out by its position/,
    );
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

describe("the consent summary's per-step params", () => {
  const baseTerms = getDefaultLinkageTerms(
    "Inviter",
    inferMetadata(LINKAGE_ONLY_COLUMNS, []),
  );

  test("a step named after an Object prototype member still renders", () => {
    // A step's `function` is partner free text, so a name that resolves only on
    // Object.prototype reaches the lookup that leads a step's rows with the
    // params a consent verdict reads. Unguarded, that lookup hands `new Set(...)`
    // a prototype member rather than a param list and throws where the summary is
    // rendered, taking the whole consent screen down with it.
    for (const name of ["constructor", "toString", "__proto__", "valueOf"]) {
      const summary = summarizeInvitation({
        linkageTerms: {
          ...baseTerms,
          linkageKeys: [
            {
              name: "date",
              elements: [
                {
                  field: "date_of_birth",
                  transform: [{ function: name, params: { a: "1" } }],
                },
              ],
            },
          ],
        },
      });
      expect(
        summary.linkageKeys[0].elements[0].transforms[0].params,
        name,
      ).toEqual(["a: 1"]);
    }
  });
});

// --- The displayed param against the executed one ----------------------------

describe("a transform param the consent summary displays", () => {
  // The acceptor consents to what this screen states, so a param displayed as
  // one value and run as another would take that consent for a match the
  // exchange does not make. Each case measures the two against each other: a
  // step REBUILT from the lines the summary displays must transform every probe
  // row exactly as the step the document decoded to does.
  //
  // One transformation survives between the display and the run, pinned in its
  // own case below rather than measured away: the compile NFC-normalizes the
  // literal a step injects or compares against. A second difference is a
  // rendering of the value rather than a change to it -- the display doubles a
  // backslash (docs/spec/DISPLAY_ESCAPE.md, Display sanitization escape
  // format) -- and is reversed here before the comparison.
  const PROBE_ROWS = [
    "",
    "7",
    "0",
    "123",
    "ab123cd",
    "abcdefghij",
    "25/12/2021",
    "12/25/2021",
    "N/A",
    "NULL",
    "UNKNOWN",
    "a-b",
    "a|b",
    "Robert",
  ];

  const ELEMENTS: TransformStep[][] = [
    [{ function: "pad_left", params: { length: 5, char: "0" } }],
    [{ function: "substring", params: { start: 3, length: 4 } }],
    [
      {
        function: "parse_date",
        params: { inputFormat: "DD/MM/YYYY", outputFormat: "YYYY.MM.DD" },
      },
    ],
    [{ function: "phonetic", params: { algorithm: "soundex" } }],
    [
      { function: "null_if", params: { value: "N/A" } },
      { function: "coalesce", params: { default: "UNKNOWN" } },
    ],
    [{ function: "null_if", params: { values: ["NULL", "UNKNOWN"] } }],
    [
      {
        function: "replace_regex",
        params: { pattern: "[0-9]+", replacement: "#" },
      },
    ],
    [{ function: "extract_regex", params: { pattern: "(\\d+)" } }],
    [{ function: "filter_regex", params: { pattern: "[0-9]" } }],
    [
      {
        function: "split_on",
        params: { delimiter: "\\|", includeOriginal: true },
      },
    ],
  ];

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

  // The value a displayed line states, read back as the type the function reads
  // the param as -- the type the document was decoded against, so the reading
  // is the function's own contract rather than a guess at the line's shape.
  const valueFromDisplay = (
    functionName: string,
    param: string,
    shown: string,
  ): unknown => {
    switch (declaredTransformParamType(functionName, param)) {
      case "integer":
        return Number(shown);
      case "boolean":
        return shown === "true";
      case "text-list":
        return JSON.parse(shown) as unknown;
      default:
        return shown.replaceAll("\\\\", "\\");
    }
  };

  // A displayed line names its param in the spelling a document writes, so
  // reading the lines back applies the camelize a decode applies before the
  // schema -- the same read path, rather than a second reading of the name.
  const stepFromDisplay = (
    functionName: string,
    lines: readonly string[],
  ): TransformStep => {
    const written = Object.fromEntries(
      lines.map((line) => {
        const separator = line.indexOf(": ");
        return [line.slice(0, separator), line.slice(separator + 2)];
      }),
    );
    const params = Object.fromEntries(
      Object.entries(camelizeKeys(written) as Record<string, string>).map(
        ([param, shown]) => [
          param,
          valueFromDisplay(functionName, param, shown),
        ],
      ),
    );
    return { function: functionName, params };
  };

  // A fan-out step returns a set, whose iteration order is not what is being
  // compared.
  const resultOf = (steps: TransformStep[], row: string) => {
    const result = runPipeline(row, steps);
    return result instanceof Set ? [...result].sort() : result;
  };

  const decoded = parseLinkageTerms(documentWith(ELEMENTS));
  const summary = summarizeInvitation({ linkageTerms: decoded });

  test.each(
    ELEMENTS.map((steps, index) => ({
      functions: steps.map((step) => step.function).join(" then "),
      index,
    })),
  )("$functions runs what it displays", ({ index }) => {
    const declaredSteps =
      decoded.linkageKeys[0].elements[index].transform ?? [];
    const displayedSteps = summary.linkageKeys[0].elements[index].transforms;
    const rebuilt = declaredSteps.map((step, stepIndex) =>
      stepFromDisplay(step.function, displayedSteps[stepIndex].params),
    );
    for (const row of PROBE_ROWS)
      expect(resultOf(rebuilt, row), `${row}`).toEqual(
        resultOf(declaredSteps, row),
      );
  });

  test("the compile normalizes a declared literal to NFC", () => {
    // The surviving transformation. replace_regex, null_if,
    // pad_left and coalesce normalize the literal they inject or compare
    // against, so a document authoring one in another normal form runs its NFC
    // equivalent while the display shows the form the document wrote.
    const authored = "André";
    const steps: TransformStep[] = [
      { function: "null_if", params: { value: "X" } },
      { function: "coalesce", params: { default: authored } },
    ];
    const terms = parseLinkageTerms(documentWith([steps]));
    const executed = runPipeline(
      "X",
      terms.linkageKeys[0].elements[0].transform as TransformStep[],
    );
    expect(executed).toBe(authored.normalize("NFC"));
    expect(executed).not.toBe(authored);
    expect(
      summarizeInvitation({ linkageTerms: terms }).linkageKeys[0].elements[0]
        .transforms[1].params[0],
    ).not.toContain(executed);
  });

  test("a multi-word param is spelled as its own refusal spells it", () => {
    // The two places an acceptor meets a param name: the row this screen
    // paints, and a refusal of that same param, whose path stops at `params`
    // and so names the key in its message alone. A reader holding both reads
    // one key rather than two spellings of it.
    const declared = { delimiter: "\\|", includeOriginal: true };
    const shown = summarizeInvitation({
      linkageTerms: parseLinkageTerms(
        documentWith([[{ function: "split_on", params: declared }]]),
      ),
    }).linkageKeys[0].elements[0].transforms[0].params.map(String);
    expect(shown).toContain("include_original: true");

    const refused = safeParseLinkageTerms(
      documentWith([
        [
          {
            function: "split_on",
            params: { ...declared, includeOriginal: "yes" },
          },
        ],
      ]),
    );
    expect(refused.success).toBe(false);
    const refusal = refused.success
      ? undefined
      : refused.error.issues
          .map((issue) => issue.message)
          .find((message) => message.startsWith("split_on "));
    expect(refusal).toContain("include_original");
    expect(refusal).not.toContain("includeOriginal");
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

describe("the allowed-character class of a field", () => {
  const defaults = getDefaultLinkageTerms("Riverbend");
  const classed = defaults.linkageFields.filter(
    (field) =>
      field.constraints !== undefined &&
      "allowedCharacters" in field.constraints,
  );
  const shown = (linkageFields: Array<LinkageField>) =>
    summarizeInvitation({
      version: "1.0.0",
      sharedSecret: "s".repeat(43),
      expires: "2099-01-01T00:00:00.000Z",
      linkageTerms: { ...defaults, linkageFields },
    } as Parameters<typeof summarizeInvitation>[0]).linkageFields.map(
      (field) => field.allowedCharacters,
    );

  test("is left out where every field declares the built-in terms' own", () => {
    expect(classed.length).toBeGreaterThan(0);
    expect(shown(defaults.linkageFields).every((c) => c === undefined)).toBe(
      true,
    );
  });

  test.each(["A-Z", "A-Z  ", "a-z ", "^A-Z ", " A-Z", "A-Z \u200b"])(
    "is shown where it differs from the built-in one: %j",
    (allowedCharacters) => {
      for (const field of classed) {
        const [value] = shown([
          { ...field, constraints: { allowedCharacters } } as LinkageField,
        ]);
        expect(value).toBeDefined();
      }
    },
  );

  test("is shown on a type the built-in terms give no class", () => {
    expect(
      shown([
        {
          name: "maiden",
          type: "maiden_name",
          constraints: { allowedCharacters: "A-Z " },
        } as LinkageField,
      ]),
    ).toEqual(["A-Z "]);
  });
});
