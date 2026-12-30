// What the `parse_date` collapse probe costs the editor's grading pass, held to
// a count rather than to a clock: the compiles it asks of `compileSteps` over a
// document at the schema's per-element step maximum. A wall-clock assertion
// would measure the machine; this measures the walk.
//
// The file is its own suite because the count needs `compileSteps` mocked, which
// vitest applies to the whole module for the whole file.
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@alcove/standardization/standardization", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@alcove/standardization/standardization")
    >();
  return { ...actual, compileSteps: vi.fn(actual.compileSteps) };
});

import { compileSteps } from "@alcove/standardization/standardization";

import { summarizeInvitation } from "../src/invitationSummary.ts";
import { MAX_TRANSFORM_STEPS } from "@alcove/linkage-terms/linkageTermsSchema";
import type {
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

const compileStepsSpy = vi.mocked(compileSteps);

/** Every step handed to `compileSteps` since the last reset, across however
 * many calls. The walk compiles one step per call and the tail reading a whole
 * slice, so the steps rather than the calls are what the cost is counted in. */
const stepsCompiled = (): number =>
  compileStepsSpy.mock.calls.reduce(
    (total, [steps]) => total + steps.length,
    0,
  );

/**
 * The most expensive shape the probe admits: one `parse_date` laying out the
 * value, then alternating `substring` and `trim_whitespace` so EVERY substring
 * ends a maximal run and every run's measured span reaches back to the
 * `parse_date`. Measuring each run on its own re-runs the probes over a span
 * that grows with the index, which is quadratic in the element's step count; one
 * forward pass over the element is linear in it.
 */
function probeShapedSteps(count: number): TransformStep[] {
  const steps: TransformStep[] = [
    {
      function: "parse_date",
      params: { inputFormat: "YYYY-MM-DD", outputFormat: "ACME-YYYYMMDD" },
    },
  ];
  while (steps.length < count) {
    steps.push({ function: "substring", params: { start: 1, length: 4 } });
    if (steps.length < count) steps.push({ function: "trim_whitespace" });
  }
  return steps.slice(0, count);
}

/** A schema-shaped document of `elementCount` elements, each declaring
 * `stepsPerElement` of the shape above against the same date field. */
function termsOf(elementCount: number, stepsPerElement: number): LinkageTerms {
  const base = getDefaultLinkageTerms("probe cost");
  return {
    ...base,
    linkageKeys: [
      {
        name: "date_of_birth",
        elements: Array.from({ length: elementCount }, (_, index) => ({
          field: "date_of_birth",
          name: `element_${index}`,
          transform: probeShapedSteps(stepsPerElement),
        })),
      },
    ],
  };
}

describe("parse_date probe cost", () => {
  beforeEach(() => {
    compileStepsSpy.mockClear();
  });

  test("the header's two verdicts of one element cost one walk between them", () => {
    // The breadth marker asks the drop verdict and then the collapse verdict of
    // the same element. Asked separately they each walk it, which is two
    // compiles per declared step on the one path that asks both; taken from one
    // grading they share the walk.
    const summary = summarizeInvitation({
      linkageTerms: termsOf(1, MAX_TRANSFORM_STEPS),
    });
    expect(summary.linkageKeys[0].headerFields).toEqual([
      "date of birth (any date)",
    ]);
    expect(stepsCompiled()).toBe(MAX_TRANSFORM_STEPS - 1);
  });
});
