import { expect, test, describe, afterEach, vi } from "vitest";

import {
  buildKeyStrings,
  StandardizedField,
  StandardizedDataset,
} from "@alcove/standardization/standardization";

import {
  ESC,
  PRINTABLE_ASCII,
  RLO,
} from "../src/testing/consent/displayEscapingFixtures.ts";
import { UnknownStandardizationFunctionError } from "@alcove/errors/errors";

import { getLogger } from "@alcove/untrusted-text/logger";

import { withUnlistedFanOutFunctions } from "@alcove/linkage-terms/testing/unlistedFanOut";

// --- buildKeyStrings ---------------------------------------------------------

describe("buildKeyStrings", () => {
  // Build a dataset from a single synthetic row where each entry in `fields`
  // is either a plain string (identity) or a string already split on "|".
  function makeDataset(
    fields: Record<string, string | string[]>,
  ): StandardizedDataset {
    const standardizedFields = Object.entries(fields).map(([name, value]) => {
      if (Array.isArray(value)) {
        const raw = value.join("|");
        return new StandardizedField(
          name,
          name,
          [{ function: "split_on", params: { delimiter: "\\|" } }],
          [{ [name]: raw }],
        );
      }
      return new StandardizedField(name, name, [], [{ [name]: value }]);
    });
    const keyOverEveryField = {
      name: "every field",
      elements: Object.keys(fields).map((field) => ({ field })),
    };
    return new StandardizedDataset(standardizedFields, [keyOverEveryField]);
  }

  const key = {
    name: "LN+DOB",
    elements: [{ field: "last_name" }, { field: "date_of_birth" }],
  };

  const logger = getLogger("cleaning");

  afterEach(() => vi.restoreAllMocks());

  // The row's aggregate charge, which no one step is expanding: distinct
  // candidates at the per-value ceiling, 1024 of which are exactly
  // MAX_ASSEMBLED_KEY_LENGTH_PER_ROW, so the 1025th pushes the row 4,096
  // characters past it. Splitting those candidates between the key's two
  // elements or holding them all in the first is what moves the crossing
  // across the boundary the fate turns on.
  const ceilingCandidates = (count: number) =>
    Array.from(
      { length: count },
      (_unused, i) => `${"A".repeat(4090)}${String(i).padStart(6, "0")}`,
    );

  test("an unrecognized function name reaches the operator as a literal", () => {
    // Classifying the key compiles every element's transform before the first
    // element is read, so terms naming a function this build does not have end
    // the exchange at the key's first row even where that row realizes no value
    // for the element declaring it. The name is partner-authored free text on
    // this path, so it is narrowed to a literal rather than echoed: neither the
    // control sequence nor the bidi override in the name reaches the operator.
    const hostileFunction = `nope${ESC}[31m${RLO}evil`;
    const key = {
      name: "LN+DOB",
      elements: [
        { field: "last_name" },
        { field: "date_of_birth", transform: [{ function: hostileFunction }] },
      ],
    };
    const rows = [{ last_name: "000", date_of_birth: "19750716" }];
    const firstElementRealizesNothing = new StandardizedDataset(
      [
        new StandardizedField(
          "last_name",
          "last_name",
          [{ function: "null_if", params: { value: "000" } }],
          rows,
        ),
        new StandardizedField("date_of_birth", "date_of_birth", [], rows),
      ],
      [key],
    );
    // The assumption: this row is excluded at the first element, so the second
    // element's transform is one no row runs.
    expect(
      buildKeyStrings(
        { ...key, elements: [key.elements[0], { field: "date_of_birth" }] },
        firstElementRealizesNothing,
        0,
        false,
        1,
      ),
    ).toBeNull();
    let raised: unknown;
    try {
      buildKeyStrings(key, firstElementRealizesNothing, 0, false, 1);
    } catch (err) {
      raised = err;
    }
    expect(raised).toBeInstanceOf(Error);
    const message = (raised as Error).message;
    expect(raised).toBeInstanceOf(UnknownStandardizationFunctionError);
    expect(message).toBe(
      "a transform step in the agreed terms cannot run on this version of Alcove (a function this build does not recognize). " +
        "Update Alcove, or ask whoever wrote the terms to remove the step.",
    );
    expect(message).not.toContain("nope");
    expect(message).toMatch(PRINTABLE_ASCII);
  });

  test("a partner-authored key name is escaped where a drop is logged", () => {
    // The one partner-authored text on these paths, at the one sink that passes
    // it along: a name holding CR/LF for log-line spoofing, an ESC that drives
    // ANSI, and a bidi override reaches the operator escaped rather than raw.
    const hostileName = `LN${ESC}[31m\r\nDOB${RLO}`;
    const info = vi.spyOn(logger, "info").mockImplementation(() => {});
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => {});
    expect(
      buildKeyStrings(
        { name: hostileName, elements: key.elements },
        makeDataset({
          last_name: ceilingCandidates(1025),
          date_of_birth: "19750716",
        }),
        0,
        false,
        1,
      ),
    ).toBeNull();

    // The cross-product advisory, the other sink on this path that passes along
    // the name: an unlisted producer's row is not dropped for width, so it is
    // warned about instead.
    withUnlistedFanOutFunctions(() =>
      buildKeyStrings(
        { name: hostileName, elements: key.elements },
        makeDataset({
          last_name: Array.from({ length: 21 }, (_unused, i) => `V${i}`),
          date_of_birth: "19750716",
        }),
        0,
        false,
        1,
      ),
    );

    expect(info).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    for (const [logged] of [...info.mock.calls, ...warn.mock.calls]) {
      expect(logged).toMatch(PRINTABLE_ASCII);
      expect(logged).toContain("LN\\x1b[31m\\x0d\\x0aDOB\\u202e");
    }
  });
});
