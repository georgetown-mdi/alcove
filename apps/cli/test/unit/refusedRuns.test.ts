import { describe, expect, test } from "vitest";
import { UsageError } from "@alcove/errors/errors";
import { compatibilityMessage } from "@alcove/linkage-terms/compatibilityMessage";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import {
  invitationRefusedRuns,
  ownTermsRefusals,
  ownTermsRefusedWarning,
  ownTermsRemedy,
  refusedRunsWarnings,
  refuseOwnTermsEveryRunRefuses,
  reviewedRefusedRuns,
} from "../../src/refusedRuns";
import { sampleTerms } from "../invitationDisplayTestSupport";

const CONFIG = "/srv/agency-b/alcove.yaml";
const NEITHER = { expectsOutput: false, shareWithPartner: false };
const EXPIRED = { reference: "DSA-1", expirationDate: "2000-01-01" };

const NO_OUTPUT = "neither you nor your partner expects output";
const HAS_EXPIRED = "legal agreement expired on 2000-01-01";

function terms(overrides: Partial<LinkageTerms> = {}): LinkageTerms {
  return { ...sampleTerms("Agency B"), ...overrides };
}

const RUNNABLE = terms();
const NO_OUTPUT_AND_EXPIRED = terms({
  output: NEITHER,
  legalAgreement: EXPIRED,
});

/** Terms no canonical encoding exists for: a transform's `señal` parameter
 * holds a Date, which JSON does not. */
function unencodableTerms(): LinkageTerms {
  const [first, ...rest] = RUNNABLE.linkageKeys;
  const [element, ...others] = first.elements;
  return terms({
    linkageKeys: [
      {
        ...first,
        elements: [
          {
            ...element,
            transform: [
              { function: "replace", params: { señal: new Date(0) } },
            ],
          },
          ...others,
        ],
      },
      ...rest,
    ],
  });
}

const OUTPUT_SETTINGS = [
  {
    field: "linkage_terms.output.expects_output",
    existing: compatibilityMessage`true`,
    incoming: compatibilityMessage`false`,
  },
  {
    field: "linkage_terms.output.share_with_partner",
    existing: compatibilityMessage`false`,
    incoming: compatibilityMessage`true`,
  },
];

/** What `run` throws, and that error as the operator is shown it. */
function thrown(run: () => void): { error: unknown; shown: string } {
  try {
    run();
  } catch (error) {
    return { error, shown: sanitizeErrorForDisplay(error) };
  }
  throw new Error("nothing was thrown");
}

describe("an invitation every run refuses", () => {
  test("is not reported where a run could take its terms", () => {
    expect(invitationRefusedRuns(RUNNABLE, mirrored(RUNNABLE), CONFIG)).toBe(
      undefined,
    );
  });

  test("with no kept configuration, the refusal gives every reason and says nothing was written", () => {
    const refused = invitationRefusedRuns(
      NO_OUTPUT_AND_EXPIRED,
      NO_OUTPUT_AND_EXPIRED,
      undefined,
    );
    expect(refused?.invitationReasons).toEqual([NO_OUTPUT, HAS_EXPIRED]);
    expect(refused?.settings).toEqual([]);
    expect(refused?.refusal).toBeInstanceOf(UsageError);
    expect(refused?.refusal.message).toBe(
      `every exchange under this invitation would be refused: ${NO_OUTPUT}; ` +
        `${HAS_EXPIRED}. Nothing was written. Ask your partner to correct ` +
        "this and send a new invitation.",
    );
  });

  test("with a kept configuration, the refusal says no edit to it helps, its path shown as given", () => {
    const configPath = "/srv/agencia-señal/alcove.yaml";
    const refused = invitationRefusedRuns(
      NO_OUTPUT_AND_EXPIRED,
      NO_OUTPUT_AND_EXPIRED,
      configPath,
    );
    expect(sanitizeErrorForDisplay(refused?.refusal)).toContain(
      `${HAS_EXPIRED}. No edit to the configuration at ${configPath} changes ` +
        "that, so nothing was changed. Ask your partner to correct this and " +
        "send a new invitation.",
    );
  });
});

describe("a party's own terms every run refuses", () => {
  test("each reason names the setting it is corrected in", () => {
    expect(ownTermsRefusals(RUNNABLE)).toEqual([]);
    expect(ownTermsRefusals(NO_OUTPUT_AND_EXPIRED)).toEqual([
      { setting: "linkage_terms.output", reason: NO_OUTPUT },
      {
        setting: "linkage_terms.legal_agreement.expiration_date",
        reason: HAS_EXPIRED,
      },
    ]);
  });

  test("a reason with no one setting to correct names linkage_terms", () => {
    const refusals = ownTermsRefusals(unencodableTerms());
    expect(refusals.length).toBeGreaterThan(0);
    expect(new Set(refusals.map(({ setting }) => setting))).toEqual(
      new Set(["linkage_terms"]),
    );
  });

  test("the remedy names each setting once, and a terms update", () => {
    expect(
      ownTermsRemedy(
        [
          { setting: "linkage_terms.output" },
          { setting: "linkage_terms.output" },
          { setting: "linkage_terms" },
        ],
        false,
      ),
    ).toBe(
      "Agree with your partner on a correction to linkage_terms.output and " +
        "linkage_terms: one of you changes it and runs 'alcove terms " +
        "update', and the other applies that with 'alcove terms apply'.",
    );
  });

  test("the remedy of an exchange set up from an invitation is a new invitation", () => {
    expect(ownTermsRemedy([{ setting: "linkage_terms.output" }], true)).toBe(
      "Agree with your partner on a correction to linkage_terms.output, then " +
        "set the exchange up from a new invitation.",
    );
  });

  test("terms a run could take are neither refused nor warned of", () => {
    expect(() =>
      refuseOwnTermsEveryRunRefuses(RUNNABLE, CONFIG, false),
    ).not.toThrow();
    expect(ownTermsRefusedWarning(RUNNABLE, "wrote the update")).toBe(
      undefined,
    );
  });

  test("the refusal says the exchange was not started, from which file, why, and what to correct", () => {
    const configPath = "/srv/agencia-señal/alcove.yaml";
    const { error, shown } = thrown(() =>
      refuseOwnTermsEveryRunRefuses(NO_OUTPUT_AND_EXPIRED, configPath, false),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(shown).toBe(
      `the exchange was not started from the configuration at ${configPath}: ` +
        `every exchange under its terms would be refused: ${NO_OUTPUT}; ` +
        `${HAS_EXPIRED}. Agree with your partner on a correction to ` +
        "linkage_terms.output and " +
        "linkage_terms.legal_agreement.expiration_date: one of you changes " +
        "it and runs 'alcove terms update', and the other applies that with " +
        "'alcove terms apply'.",
    );
  });

  test("the refusal of a new invitation says none was made, and gives the invitation remedy", () => {
    const { shown } = thrown(() =>
      refuseOwnTermsEveryRunRefuses(
        terms({ output: NEITHER }),
        CONFIG,
        true,
        "no invitation was made",
      ),
    );
    expect(shown).toMatch(/^no invitation was made from the configuration at /);
    expect(shown).toMatch(/then set the exchange up from a new invitation\.$/);
  });

  test("the warning says what the command did, then why and what to correct", () => {
    expect(
      ownTermsRefusedWarning(terms({ output: NEITHER }), "wrote the update"),
    ).toBe(
      "wrote the update, but every exchange under its terms would be " +
        `refused: ${NO_OUTPUT}. Agree with your partner on a correction to ` +
        "linkage_terms.output: one of you changes it and runs 'alcove terms " +
        "update', and the other applies that with 'alcove terms apply'.",
    );
  });

  test("the warning escapes a reason's own text", () => {
    const warning = ownTermsRefusedWarning(unencodableTerms(), "wrote it");
    expect(warning).toContain("se\\xf1al");
    expect(warning).not.toContain("ñ");
  });
});

describe("an acceptance that wrote its files over terms every run refuses", () => {
  const refusal = new UsageError("unused");
  const FROM_INVITATION =
    "every exchange under this invitation would be refused: " +
    `${NO_OUTPUT}; ${HAS_EXPIRED}. Before you run 'alcove exchange', ask ` +
    "your partner to correct this and send a terms update or a new invitation.";

  test("warns of the invitation's reasons alone, and asks the partner", () => {
    expect(
      refusedRunsWarnings(
        {
          invitationReasons: [NO_OUTPUT, HAS_EXPIRED],
          settings: [],
          refusal,
        },
        CONFIG,
      ),
    ).toEqual([FROM_INVITATION]);
  });

  test("warns of the settings alone, each with both values, naming the file as given", () => {
    const configPath = "/srv/agencia-señal/alcove.yaml";
    expect(
      refusedRunsWarnings(
        { invitationReasons: [], settings: OUTPUT_SETTINGS, refusal },
        configPath,
      ),
    ).toEqual([
      `the configuration at ${configPath} and this invitation do not agree ` +
        "on who gets the result, so every exchange from this file would be " +
        "refused. Before you run 'alcove exchange', change each setting " +
        "below in the file to the value required:\n" +
        "  - linkage_terms.output.expects_output: existing true vs required false\n" +
        "  - linkage_terms.output.share_with_partner: existing false vs required true",
    ]);
  });

  test("warns of both, the invitation's reasons first", () => {
    const warnings = refusedRunsWarnings(
      {
        invitationReasons: [NO_OUTPUT, HAS_EXPIRED],
        settings: OUTPUT_SETTINGS,
        refusal,
      },
      CONFIG,
    );
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toBe(FROM_INVITATION);
    expect(warnings[1]).toContain(`the configuration at ${CONFIG} and this`);
  });

  test("the review line states the kept value and the required one apart", () => {
    expect(
      reviewedRefusedRuns({
        invitationReasons: [HAS_EXPIRED],
        settings: OUTPUT_SETTINGS.slice(0, 1),
      }),
    ).toEqual({
      reasons: [HAS_EXPIRED],
      settings: [
        {
          setting: "linkage_terms.output.expects_output",
          kept: "true",
          required: "false",
        },
      ],
    });
  });
});

/** The partner's side of `own`. */
function mirrored(own: LinkageTerms): LinkageTerms {
  return {
    ...own,
    output: {
      expectsOutput: own.output.shareWithPartner,
      shareWithPartner: own.output.expectsOutput,
    },
  };
}
