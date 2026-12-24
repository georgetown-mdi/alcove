import { afterEach, describe, expect, test, vi } from "vitest";

import {
  assembleKeyStrings,
  buildKeyStrings,
  StandardizedDataset,
  StandardizedField,
} from "@alcove/standardization/standardization";
import type { LinkageKey } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  MAX_KEY_ELEMENTS,
  safeParseLinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_KEY_CANDIDATE_WIDTH } from "@alcove/linkage-terms/fanOutFunctions";
import {
  ESC,
  PRINTABLE_ASCII,
  RLO,
} from "../src/testing/consent/displayEscapingFixtures.ts";
import {
  UnknownStandardizationFunctionError,
  UsageError,
} from "@alcove/errors/errors";
import { getLogger } from "@alcove/untrusted-text/logger";
import { loneSurrogateIndex } from "@alcove/untrusted-text/wellFormedString";

// The reference form: every combination of one candidate per element, built as
// an array of parts and joined in element order.
// With `sortedPair`, each combination's two parts at those positions are put
// in sorted order before the join.
function referenceKeyStrings(
  candidates: string[][],
  sortedPair?: readonly [number, number],
): string[] {
  return candidates
    .reduce<string[][]>(
      (acc, arr) => acc.flatMap((prefix) => arr.map((v) => [...prefix, v])),
      [[]],
    )
    .map((parts) => {
      if (sortedPair !== undefined) {
        const [low, high] = sortedPair;
        const pair = [parts[low], parts[high]].sort();
        parts[low] = pair[0];
        parts[high] = pair[1];
      }
      return parts.join("");
    });
}

// A seeded generator, so a failing shape reproduces.
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Empty strings, duplicates, a combining mark, and a surrogate pair, so the
// comparison also covers the candidates a set would collapse.
const CANDIDATE_POOL = ["", "A", "B", "AB", "é", "\u{1F600}", "123"];

function candidateLists(
  widths: readonly number[],
  random: () => number,
): string[][] {
  return widths.map((width) =>
    Array.from(
      { length: width },
      (_unused, i) =>
        `${CANDIDATE_POOL[Math.floor(random() * CANDIDATE_POOL.length)]}${i % 3 === 0 ? "" : i}`,
    ),
  );
}

// The per-row count cap is the key candidate width, so these are the shapes a
// row can reach assembly with.
const MAX_COMBINATIONS = MAX_KEY_CANDIDATE_WIDTH;

function widthShapes(elementCount: number): number[][] {
  const narrow = (): number[] => new Array<number>(elementCount).fill(1);
  const shapes: number[][] = [narrow()];
  for (const wide of [2, 33, 991, MAX_COMBINATIONS]) {
    const wideFirst = narrow();
    wideFirst[0] = wide;
    const wideLast = narrow();
    wideLast[elementCount - 1] = wide;
    shapes.push(wideFirst, wideLast);
  }
  if (elementCount >= 3) {
    const spread = narrow();
    spread[0] = 4;
    spread[Math.floor(elementCount / 2)] = 16;
    spread[elementCount - 1] = 16;
    shapes.push(spread);
  }
  return shapes;
}

describe("assembleKeyStrings", () => {
  test("yields the reference form's key strings, in its order", () => {
    const random = seededRandom(20261107);
    for (const elementCount of [1, 2, 3, 5, 16, 64, 255, MAX_KEY_ELEMENTS]) {
      const shapes = widthShapes(elementCount);
      // A random shape within the cap: each element's width divides what the
      // ones before it left.
      for (let trial = 0; trial < 4; trial++) {
        let room = MAX_COMBINATIONS;
        shapes.push(
          Array.from({ length: elementCount }, () => {
            const width = 1 + Math.floor(random() * Math.min(room, 6));
            room = Math.floor(room / width);
            return width;
          }),
        );
      }
      for (const widths of shapes) {
        const product = widths.reduce((total, width) => total * width, 1);
        expect(product).toBeLessThanOrEqual(MAX_COMBINATIONS);
        const candidates = candidateLists(widths, random);
        expect(
          assembleKeyStrings(candidates),
          `${elementCount} elements, widths ${widths.filter((w) => w > 1).join("x")}`,
        ).toEqual(referenceKeyStrings(candidates));
      }
    }
  });

  test("with a sorted pair, yields the reference form's key strings", () => {
    // The order of the strings is the builder's own; the set is what a row
    // contributes, so the two are compared sorted.
    const random = seededRandom(20261108);
    for (const elementCount of [2, 3, 5, 16]) {
      const pairs: Array<[number, number]> = [
        [0, 1],
        [0, elementCount - 1],
        [elementCount - 2, elementCount - 1],
      ];
      for (const sortedPair of pairs)
        for (const widths of widthShapes(elementCount).slice(0, 6)) {
          const candidates = candidateLists(widths, random);
          expect(
            assembleKeyStrings(candidates, sortedPair).sort(),
            `${elementCount} elements, pair ${sortedPair.join(",")}`,
          ).toEqual(referenceKeyStrings(candidates, sortedPair).sort());
        }
    }
  });

  test("agrees with the reference form at its edges", () => {
    expect(assembleKeyStrings([])).toEqual(referenceKeyStrings([]));
    expect(assembleKeyStrings([])).toEqual([""]);
    for (const candidates of [[[]], [["A"], []], [[], ["A", "B"]]])
      expect(assembleKeyStrings(candidates)).toEqual(
        referenceKeyStrings(candidates),
      );
  });
});

describe("buildKeyStrings assembly", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const silenceWideRowAdvisory = () =>
    vi.spyOn(getLogger("cleaning"), "warn").mockImplementation(() => {});

  // The candidates one element realizes alone, read through the builder so the
  // reference below assembles exactly what the key's own elements produce.
  const elementCandidates = (
    element: LinkageKey["elements"][number],
    dataset: StandardizedDataset,
    isReceiver: boolean,
  ): string[] => [
    ...(buildKeyStrings(
      { name: "one", elements: [element] },
      dataset,
      0,
      isReceiver,
    ) ?? []),
  ];

  const expectedKeyStrings = (lists: string[][]): Set<string> =>
    new Set(referenceKeyStrings(lists).map((s) => s.normalize("NFC")));

  test("a wide element first or last derives the reference set for both roles", () => {
    silenceWideRowAdvisory();
    const wideValue = Array.from({ length: 45 }, (_unused, i) =>
      String.fromCodePoint(0x41 + i),
    ).join("");
    const rows = [{ W: wideValue, N: "x" }];
    const wide = {
      field: "w",
      transform: [{ function: "substring", params: { start: 1, length: 45 } }],
      generateFuzzyComparisons: "transpositions" as const,
    };
    const narrow = { field: "n" };
    for (const wideFirst of [true, false]) {
      const narrowElements = new Array(MAX_KEY_ELEMENTS - 1).fill(narrow);
      const key: LinkageKey = {
        name: "K",
        elements: wideFirst
          ? [wide, ...narrowElements]
          : [...narrowElements, wide],
      };
      const dataset = new StandardizedDataset(
        [
          new StandardizedField("w", "W", [], rows),
          new StandardizedField("n", "N", [], rows),
        ],
        [key],
      );
      for (const isReceiver of [false, true]) {
        const lists = key.elements.map((element) =>
          elementCandidates(element, dataset, isReceiver),
        );
        // The receiver alone expands transpositions: 45 * 44 / 2 + 1.
        expect(lists[wideFirst ? 0 : MAX_KEY_ELEMENTS - 1]).toHaveLength(
          isReceiver ? 991 : 1,
        );
        expect(
          buildKeyStrings(key, dataset, 0, isReceiver),
          `wideFirst=${wideFirst} isReceiver=${isReceiver}`,
        ).toEqual(expectedKeyStrings(lists));
      }
    }
  });

  test("a swap key derives the reference set with its pair sorted, in both roles", () => {
    const split = [{ function: "split_on", params: { delimiter: "," } }];
    const key: LinkageKey = {
      name: "FN+LN+N",
      elements: [
        { field: "first_name", transform: split },
        { field: "last_name", transform: split },
        { field: "n" },
      ],
      swap: ["first_name", "last_name"],
    };
    const rows = [{ FN: "JANE,J,JAYNE", LN: "SMITH,SMYTH,S,SM", N: "é" }];
    const dataset = new StandardizedDataset(
      [
        new StandardizedField("first_name", "FN", [], rows),
        new StandardizedField("last_name", "LN", [], rows),
        new StandardizedField("n", "N", [], rows),
      ],
      [key],
    );
    for (const isReceiver of [false, true]) {
      const [first, last, n] = key.elements.map((element) =>
        elementCandidates(element, dataset, isReceiver),
      );
      expect(first).toHaveLength(3);
      expect(last).toHaveLength(4);
      const expected = new Set(
        referenceKeyStrings([first, last, n], [0, 1]).map((s) =>
          s.normalize("NFC"),
        ),
      );
      // Every one of the 12 combinations sorts to a distinct string.
      expect(expected.size).toBe(12);
      expect(
        buildKeyStrings(key, dataset, 0, isReceiver),
        `${isReceiver}`,
      ).toEqual(expected);
    }
  });
});

describe("buildKeyStrings with a code unit slice through an astral character", () => {
  const keyStringsOf = (start: number, length: number): Set<string> | null => {
    const key: LinkageKey = {
      name: "K",
      elements: [
        {
          field: "n",
          transform: [{ function: "substring", params: { start, length } }],
        },
      ],
    };
    const dataset = new StandardizedDataset(
      [new StandardizedField("n", "N", [], [{ N: "a\u{1F600}b" }])],
      [key],
    );
    return buildKeyStrings(key, dataset, 0);
  };

  test.each([
    ["a leading high surrogate", 1, 2, "a\ufffd"],
    ["a trailing low surrogate", 3, 2, "\ufffdb"],
    ["a whole pair", 2, 2, "\u{1F600}"],
    ["no surrogate", 1, 1, "a"],
  ])("%s gives a well-formed key string", (_label, start, length, expected) => {
    expect(keyStringsOf(start, length)).toEqual(new Set([expected]));
  });
});

describe("buildKeyStrings with candidates that differ only in a lone surrogate", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const split = [{ function: "split_on", params: { delimiter: "," } }];
  const lone = (count: number): string =>
    Array.from({ length: count }, (_unused, i) =>
      String.fromCharCode(0xd800 + i),
    ).join(",");

  test("a swap pair sorts on the replaced values, so both parties build one key string", () => {
    // A lone surrogate sorts below U+E000 and U+FFFD above it, so sorting
    // before the replacement puts the same two values in opposite orders.
    const key: LinkageKey = {
      name: "FN+LN",
      elements: [
        { field: "first_name", transform: split },
        { field: "last_name", transform: split },
      ],
      swap: ["first_name", "last_name"],
    };
    const keyStringOf = (firstName: string, lastName: string) =>
      buildKeyStrings(
        key,
        new StandardizedDataset(
          [
            new StandardizedField("first_name", "FN", [], [{ FN: firstName }]),
            new StandardizedField("last_name", "LN", [], [{ LN: lastName }]),
          ],
          [key],
        ),
        0,
      );
    expect(keyStringOf("\ud800", "\ue000")).toEqual(new Set(["\ue000\ufffd"]));
    expect(keyStringOf("\ufffd", "\ue000")).toEqual(new Set(["\ue000\ufffd"]));
  });

  test("candidates that collapse on replacement count once against the projected count cap", () => {
    // 33 x 33 distinct raw candidates is 1089 combinations, over the 1024 cap
    // that drops a fanning row; replaced, each element holds one candidate.
    const info = vi
      .spyOn(getLogger("cleaning"), "info")
      .mockImplementation(() => {});
    const key: LinkageKey = {
      name: "A+B",
      elements: [
        { field: "a", transform: split },
        { field: "b", transform: split },
      ],
    };
    const dataset = new StandardizedDataset(
      [
        new StandardizedField("a", "A", [], [{ A: lone(33) }]),
        new StandardizedField("b", "B", [], [{ B: lone(33) }]),
      ],
      [key],
    );
    expect(buildKeyStrings(key, dataset, 0)).toEqual(new Set(["\ufffd\ufffd"]));
    expect(info).not.toHaveBeenCalled();
  });
});

describe("every key string the production pipeline yields is well-formed", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const keyStringsOf = (
    key: LinkageKey,
    rows: Array<Record<string, string>>,
    isReceiver: boolean,
  ): Set<string> => {
    const dataset = new StandardizedDataset(
      [
        new StandardizedField("d", "D", [], rows),
        new StandardizedField("t", "T", [], rows),
      ],
      [key],
    );
    return buildKeyStrings(key, dataset, 0, isReceiver) ?? new Set<string>();
  };

  const expectWellFormed = (keyStrings: Set<string>, label: string) => {
    expect(keyStrings.size, label).toBeGreaterThan(0);
    for (const keyString of keyStrings)
      expect(loneSurrogateIndex(keyString), `${label}: ${keyString}`).toBe(-1);
  };

  const TEXT_KINDS = ["transpositions", "edit_distances"] as const;
  const DATE_KINDS = [
    "adjacent_years",
    "adjacent_days",
    "day_month_swaps",
  ] as const;

  test.each(TEXT_KINDS)(
    "a lone surrogate under %s fuzzy comparisons, in either role",
    (kind) => {
      for (const isReceiver of [false, true])
        for (const value of [
          "a\ud800b",
          "\udc00ab\u{1F600}",
          "\ud800\udc00x",
        ]) {
          const key: LinkageKey = {
            name: "K",
            elements: [
              {
                field: "t",
                transform: [
                  { function: "substring", params: { start: 1, length: 6 } },
                ],
                generateFuzzyComparisons: kind,
              },
            ],
          };
          expectWellFormed(
            keyStringsOf(key, [{ D: "", T: value }], isReceiver),
            `${kind} receiver=${isReceiver} ${JSON.stringify(value)}`,
          );
        }
    },
  );

  test.each(TEXT_KINDS)(
    "a substring that splits an astral character under %s fuzzy comparisons",
    (kind) => {
      for (const isReceiver of [false, true])
        for (const [start, length] of [
          [1, 2],
          [3, 2],
          [2, 1],
        ]) {
          const key: LinkageKey = {
            name: "K",
            elements: [
              {
                field: "t",
                transform: [
                  { function: "substring", params: { start, length } },
                ],
                generateFuzzyComparisons: kind,
              },
            ],
          };
          expectWellFormed(
            keyStringsOf(key, [{ D: "", T: "a\u{1F600}bc" }], isReceiver),
            `${kind} receiver=${isReceiver} substring ${start},${length}`,
          );
        }
    },
  );

  test.each(DATE_KINDS)(
    "a lone surrogate beside a canonical date under %s fuzzy comparisons",
    (kind) => {
      for (const isReceiver of [false, true]) {
        const key: LinkageKey = {
          name: "K",
          elements: [
            { field: "d", generateFuzzyComparisons: kind },
            {
              field: "t",
              transform: [
                { function: "substring", params: { start: 1, length: 2 } },
              ],
            },
          ],
        };
        expectWellFormed(
          keyStringsOf(key, [{ D: "20240315", T: "a\u{1F600}b" }], isReceiver),
          `${kind} receiver=${isReceiver}`,
        );
      }
    },
  );

  test.each(DATE_KINDS)(
    "a lone surrogate in the date under %s fuzzy comparisons is refused",
    (kind) => {
      const key: LinkageKey = {
        name: "K",
        elements: [{ field: "d", generateFuzzyComparisons: kind }],
      };
      expect(() =>
        keyStringsOf(key, [{ D: "2024\ud80015", T: "" }], true),
      ).toThrow(UsageError);
    },
  );
});

describe("an element transform that does not compile at the run", () => {
  // A document parsed afresh has not been through the accept boundary's
  // compile check, so the run is where its transforms first compile.
  const refusalAtTheRun = (step: {
    function: string;
    params?: Record<string, unknown>;
  }): unknown => {
    const decoded = safeParseLinkageTerms({
      version: "1.0.0",
      identity: "Test Party",
      date: "2025-01-01",
      algorithm: "psi",
      output: { expectsOutput: true, shareWithPartner: false },
      deduplicate: false,
      linkageFields: [{ name: "ssn", type: "ssn" }],
      linkageKeys: [
        {
          name: "SSN",
          elements: [
            {
              field: "ssn",
              transform: [step],
            },
          ],
        },
      ],
    });
    expect(decoded.success).toBe(true);
    if (!decoded.success) return undefined;
    const terms = decoded.data;
    expect(terms.linkageKeys[0].elements[0].transform?.[0]).toEqual(step);
    const dataset = new StandardizedDataset(
      [new StandardizedField("ssn", "SSN", [], [{ SSN: "123456789" }])],
      terms.linkageKeys,
    );
    try {
      buildKeyStrings(terms.linkageKeys[0], dataset, 0);
    } catch (err) {
      return err;
    }
    return undefined;
  };

  test("a step whose parameters do not build sends whoever wrote the terms to correct it", () => {
    const algorithm = `metaphone${ESC}[31m${RLO}x`;
    const raised = refusalAtTheRun({
      function: "phonetic",
      params: { algorithm },
    });
    expect(raised).toBeInstanceOf(UsageError);
    expect(raised).not.toBeInstanceOf(UnknownStandardizationFunctionError);
    const message = (raised as Error).message;
    expect(message).toBe(
      'a transform step in the agreed terms cannot be built from the parameters it declares ("phonetic"). ' +
        "Whoever wrote the terms must correct that step's parameters or remove the step, which changes the agreed terms.",
    );
    expect(message).not.toContain("metaphone");
    expect(message).toMatch(PRINTABLE_ASCII);
    expect((raised as Error).cause).toBeUndefined();
  });

  test("a step whose function this build does not have says to update or remove it", () => {
    // The parse refuses a control character in a function name, so the name
    // holding one is driven unparsed, in standardization.test.ts.
    const raised = refusalAtTheRun({ function: "nope_evil" });
    expect(raised).toBeInstanceOf(UnknownStandardizationFunctionError);
    const message = (raised as Error).message;
    expect(message).toBe(
      "a transform step in the agreed terms cannot run on this version of Alcove (a function this build does not recognize). " +
        "Update Alcove, or ask whoever wrote the terms to remove the step.",
    );
    expect(message).not.toContain("nope");
    expect(message).toMatch(PRINTABLE_ASCII);
    expect((raised as Error).cause).toBeUndefined();
  });
});
