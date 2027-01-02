import { afterEach, describe, expect, test, vi } from "vitest";
import YAML, { Alias, type Document, YAMLParseError, YAMLSeq } from "yaml";

import {
  editSensitiveYamlDocument,
  parseSensitiveYaml,
  SensitiveYamlParseError,
} from "../src/sensitiveFile.ts";

const LABEL = "the document";
const LIBRARY_OPTIONS = { logLevel: "error", maxAliasCount: 100 } as const;
const YAML_1_1 = "%YAML 1.1\n---\n";

afterEach(() => {
  vi.restoreAllMocks();
});

const references = (count: number): string =>
  `a: &x 1\nb: [${Array.from({ length: count }, () => "*x").join(", ")}]\n`;

// The list holds two of the references, then a scalar by an alias, which makes
// every later reference count twice.
const cyclicReferences = (count: number): string =>
  `[&b 1, &a [*a, *a, *b], ${"*a, ".repeat(count - 2)}]\n`;

/** Documents both readers accept, with the value each gives. */
const accepted: Array<[name: string, source: string, value: unknown]> = [
  ["an alias of a scalar", "a: &x 1\nb: *x\n", { a: 1, b: 1 }],
  ["an alias of a map", "a: &x {c: 1}\nb: *x\n", { a: { c: 1 }, b: { c: 1 } }],
  ["one anchor name used twice", "[&x 1, *x, &x 2, *x]\n", [1, 1, 2, 2]],
  [
    "an anchor name used again inside its own anchor",
    "[&x [&x 1, *x], *x]\n",
    [[1, 1], 1],
  ],
  ["an alias key", "- &x a\n- {*x : 1}\n", ["a", { a: 1 }]],
  ["an anchored key and an alias of it", "&x a: 1\nb: *x\n", { a: 1, b: "a" }],
  [
    "an alias of an anchor holding an alias",
    "[&x 1, &y [*x], *y]\n",
    [1, [1], [1]],
  ],
  [
    "a merge key as plain text",
    "a: &x {b: 1}\n<<: *x\n",
    {
      a: { b: 1 },
      "<<": { b: 1 },
    },
  ],
  [
    "a merge under YAML 1.1",
    `${YAML_1_1}a: &x {b: 1}\nc:\n  <<: *x\n  d: 2\n`,
    { a: { b: 1 }, c: { b: 1, d: 2 } },
  ],
  [
    "a merge of a list of aliases under YAML 1.1",
    `${YAML_1_1}a: &x {b: 1}\nc: &y {b: 2, d: 3}\ne: {<<: [*x, *y]}\n`,
    { a: { b: 1 }, c: { b: 2, d: 3 }, e: { b: 1, d: 3 } },
  ],
  [
    "99 references to one anchor",
    references(99),
    { a: 1, b: Array.from({ length: 99 }, () => 1) },
  ],
  [
    "an ordered map",
    "!!omap [a: 1, b: 2]\n",
    new Map([
      ["a", 1],
      ["b", 2],
    ]),
  ],
  ["an empty ordered map", "!!omap []\n", new Map()],
  [
    "an ordered map in an ordered map",
    "!!omap [a: !!omap [a: 1], b: 2]\n",
    new Map<string, unknown>([
      ["a", new Map([["a", 1]])],
      ["b", 2],
    ]),
  ],
  [
    "an ordered map in block form",
    "m: !!omap\n  - a: 1\n  - b: 2\n",
    {
      m: new Map([
        ["a", 1],
        ["b", 2],
      ]),
    },
  ],
  [
    "an ordered map under YAML 1.1",
    `${YAML_1_1}!!omap [a: 1, b: 2]\n`,
    new Map([
      ["a", 1],
      ["b", 2],
    ]),
  ],
  ["an empty value with the tag", "a: !!omap\n", { a: "" }],
  [
    "150 references to an empty list",
    `a: &x []\nb: [${"*x, ".repeat(150)}]\n`,
    { a: [], b: Array.from({ length: 150 }, () => []) },
  ],
  ["the tag on a map", "!!omap {a: 1}\n", { a: 1 }],
];

/** Documents both readers refuse, and the position the refusal names. */
const refused: Array<
  [name: string, source: string, at: [number, number] | undefined]
> = [
  ["an alias before its anchor", "a: *x\nb: &x 1\n", undefined],
  ["an alias with no anchor", "a: *x\n", undefined],
  ["100 references to one anchor", references(100), undefined],
  ["101 references to one anchor", references(101), undefined],
  [
    "references multiplied through nested anchors",
    "a: &x [1]\nb: &y [*x, *x, *x, *x, *x]\n" +
      "c: &z [*y, *y, *y, *y, *y]\nd: [*z, *z, *z, *z, *z]\n",
    undefined,
  ],
  ["50 references to a list inside itself", cyclicReferences(50), undefined],
  ["an ordered map of a repeated key", "!!omap [a: 1, b: 2, a: 3]\n", [1, 1]],
  [
    "an ordered map of a repeated key in an ordered map",
    "!!omap [a: 1,\n  b: !!omap [c: 1, c: 2]]\n",
    [2, 6],
  ],
  [
    "a repeated key in an ordered map under YAML 1.1",
    `${YAML_1_1}!!omap [a: 1, a: 2]\n`,
    [3, 1],
  ],
  ["an ordered map item of two keys", "!!omap\n- a: 1\n  b: 2\n", [1, 1]],
];

const positionOf = (err: unknown): [number, number] | undefined => {
  const at = (err as YAMLParseError).linePos?.[0];
  return at === undefined ? undefined : [at.line, at.col];
};

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  throw new Error("expected a throw");
}

const edits: Array<[string, (doc: Document) => void]> = [
  ["no edit", () => {}],
  [
    "an added map",
    (doc) => doc.set("new", doc.createNode(new Map([["k", 1]]))),
  ],
];

describe("aliases and ordered maps read as the library reads them", () => {
  test.each(accepted)("%s", (_name, source, value) => {
    expect(YAML.parse(source, LIBRARY_OPTIONS)).toEqual(value);
    expect(parseSensitiveYaml(source, LABEL)).toEqual(value);
  });

  test("an alias inside its own anchor", () => {
    const parsed = parseSensitiveYaml("&x [1, *x]\n", LABEL) as Array<unknown>;
    expect(parsed[0]).toBe(1);
    expect(parsed[1]).toBe(parsed);
  });

  test("two aliases of one anchor give one object", () => {
    const parsed = parseSensitiveYaml("[&x {a: 1}, *x, *x]\n", LABEL);
    const [anchor, first, second] = parsed as Array<unknown>;
    expect(first).toBe(anchor);
    expect(second).toBe(anchor);
  });

  test("49 references to a list inside itself", () => {
    const source = cyclicReferences(49);
    expect(YAML.parse(source, LIBRARY_OPTIONS)).toHaveLength(49);
    expect(parseSensitiveYaml(source, LABEL)).toHaveLength(49);
  });

  test.each(refused)("refused: %s", (_name, source, at) => {
    expect(
      positionOf(thrownBy(() => YAML.parse(source, LIBRARY_OPTIONS))),
    ).toEqual(at);
    const refusal = thrownBy(() => parseSensitiveYaml(source, LABEL));
    expect(refusal).toBeInstanceOf(SensitiveYamlParseError);
    expect((refusal as Error).message).toBe(
      `${LABEL} could not be parsed as YAML` +
        (at === undefined
          ? ""
          : `: a YAML syntax error at line ${at[0]}, column ${at[1]}`),
    );
  });

  // The library's writer, whose text parses and renders back to itself, is
  // what an edit returns where it cannot keep the source's own lines.
  describe.each(edits)("written after %s", (_edit, edit) => {
    const mappings = [...accepted, ...refused].filter(
      ([, source]) => !/^(\[|- |!!omap)/m.test(source),
    );
    test.each(mappings)("%s", (_name, source) => {
      const expected = YAML.parseDocument(source, LIBRARY_OPTIONS);
      if (expected.errors.length > 0) {
        expect(() => editSensitiveYamlDocument(source, LABEL, edit)).toThrow(
          SensitiveYamlParseError,
        );
        return;
      }
      edit(expected);
      const render = () => expected.toString();
      let text: string;
      try {
        text = render();
      } catch {
        expect(() => editSensitiveYamlDocument(source, LABEL, edit)).toThrow(
          "could not be serialized as YAML",
        );
        return;
      }
      const edited = editSensitiveYamlDocument(source, LABEL, edit);
      expect(YAML.parseDocument(edited, LIBRARY_OPTIONS).toString()).toBe(text);
    });
  });
});

describe("the cost of an alias and of an ordered map's key", () => {
  test("an alias is resolved from its one target", () => {
    const resolve = vi.spyOn(Alias.prototype, "resolve");
    const pairs = Array.from(
      { length: 1_000 },
      (_, i) => `&a${i} ${i}, *a${i}`,
    );
    expect(parseSensitiveYaml(`[${pairs.join(", ")}]`, LABEL)).toHaveLength(
      2_000,
    );
    expect(resolve).toHaveBeenCalledTimes(1_000);
    for (const [, context] of resolve.mock.calls)
      expect(context?.aliasResolveCache).toHaveLength(1);
  });

  test("the contents of an empty list are read once for all its aliases", () => {
    const toJS = vi.spyOn(YAMLSeq.prototype, "toJSON");
    const resolve = vi.spyOn(Alias.prototype, "resolve");
    const source = `[&b 1, &x [[], [*x]], ${"*x, ".repeat(1_000)}]`;
    expect(parseSensitiveYaml(source, LABEL)).toHaveLength(1_002);
    expect(resolve).not.toHaveBeenCalled();
    expect(toJS).toHaveBeenCalledTimes(4);
  });

  test("an ordered map of 120,000 keys parses", () => {
    const keys = Array.from({ length: 120_000 }, (_, i) => `k${i}: 1`);
    const parsed = parseSensitiveYaml(`!!omap [${keys.join(", ")}]`, LABEL);
    expect((parsed as Map<string, number>).size).toBe(120_000);
  }, 15_000);
});
