import { describe, expect, test } from "vitest";
import YAML, { YAMLParseError } from "yaml";

import {
  editSensitiveYamlDocument,
  parseSensitiveYaml,
  SensitiveYamlParseError,
} from "../src/sensitiveFile.ts";
import { repeatedKeyCheck } from "../src/internal/repeatedYamlKeys.ts";

const LABEL = "the document";

/** Each document, and where its first repeated key is, or undefined where the
 *  document holds none the library refuses. */
const documents: Array<
  [name: string, source: string, repeatedAt: [number, number] | undefined]
> = [
  ["a block map", "a: 1\nb: 2\na: 3\n", [3, 1]],
  ["a flow map", "{a: 1, b: 2, a: 3}\n", [1, 14]],
  ["a flow map over lines", "m: {\n  a: 1,\n  a: 2\n}\n", [3, 3]],
  ["a nested block map", "m:\n  n:\n    a: 1\n    a: 2\n", [4, 5]],
  ["a map in a list", "- a: 1\n- a: 1\n  b: 2\n  b: 3\n", [4, 3]],
  ["one key in two maps", "m: {a: 1}\nn: {a: 1}\na: 1\n", undefined],
  ["several repeats", "a: 1\na: 2\nb: 1\nb: 2\na: 3\n", [2, 1]],
  ["the first key three times", "a: 1\na: 2\na: 3\n", [2, 1]],
  [
    "a repeat in a value under a repeated key",
    "a: 1\na: {b: 1, b: 2}\n",
    [2, 1],
  ],
  [
    "a repeat in a flow value, then of its key",
    "{a: 1, a: {b: 1, b: 2}}\n",
    [1, 18],
  ],
  [
    "a repeat in a flow value of a later key",
    "a: {b: 1, b: 2}\na: 1\n",
    [1, 11],
  ],
  ["quoted and plain forms of one text", 'ab: 1\n"ab": 2\n', [2, 1]],
  ["single and double quotes", "'ab': 1\n\"\\x61b\": 2\n", [2, 1]],
  ["a number and its quoted text", '1: a\n"1": b\n', undefined],
  ["two forms of one number", "1: a\n0x1: b\n", [2, 1]],
  ["an integer and a float of one value", "1: a\n1.0: b\n", [2, 1]],
  ["zero and minus zero", "0: a\n-0.0: b\n", [2, 1]],
  ["two not-a-number keys", ".nan: a\n.NaN: b\n", undefined],
  ["two infinities", ".inf: a\n+.inf: b\n", [2, 1]],
  ["two forms of null", "null: a\n~: b\n", [2, 1]],
  ["an empty key and null", "? \n: a\nnull: b\n", [3, 1]],
  ["two empty keys", "{: a, : b}\n", [1, 7]],
  ["null and its quoted text", 'null: a\n"null": b\n', undefined],
  ["two forms of a boolean", "true: a\nTrue: b\n", [2, 1]],
  ["a boolean and its quoted text", 'true: a\n"true": b\n', undefined],
  ["a tagged key", '!!str 1: a\n"1": b\n', [2, 1]],
  ["an anchored key", "&x a: 1\n&y a: 2\n", [2, 4]],
  ["an alias key beside its anchor's text", "&x a: 1\n*x : 2\n", undefined],
  ["one alias key twice", "- &x a\n- *x : 1\n  *x : 2\n", undefined],
  ["an alias value", "a: &x {b: 1}\nc: *x\n", undefined],
  ["a merge key as plain text", "a: &x {b: 1}\n<<: *x\n<<: *x\n", [3, 1]],
  [
    "two merge keys under YAML 1.1",
    "%YAML 1.1\n---\na: &x {b: 1}\n<<: *x\n<<: *x\n",
    undefined,
  ],
  [
    "a merged key written again under YAML 1.1",
    "%YAML 1.1\n---\na: &x {b: 1}\nc:\n  <<: *x\n  b: 2\n",
    undefined,
  ],
  ["two equal maps as keys", "? {a: 1}\n: x\n? {a: 1}\n: y\n", undefined],
  ["a repeat inside a map key", "? {a: 1, a: 2}\n: x\n", [1, 10]],
  ["two equal lists as keys", "[a]: 1\n[a]: 2\n", undefined],
  ["a block scalar key", '? |\n  a\n: 1\n"a\\n": 2\n', [4, 1]],
  ["keys with comments", "a: 1 # one\n# two\na: 2\n", [3, 1]],
  ["Windows line ends", "a: 1\r\nb: 2\r\na: 3\r\n", [3, 1]],
  ["keys outside ASCII", "\u{1f600}\u00e9: {x: 1, x: 2}\n", [1, 13]],
  ["__proto__ and constructor", "__proto__: 1\nconstructor: 2\n", undefined],
  ["__proto__ twice", "__proto__: 1\n__proto__: 2\n", [2, 1]],
  ["a set", "!!set {a, b, a}\n", [1, 14]],
  ["an empty document", "", undefined],
  ["a comment alone", "# nothing\n", undefined],
  ["an empty map", "{}\n", undefined],
  ["a scalar", "a\n", undefined],
];

// Documents the library refuses for another error, or for several at once: the
// refusal names the one it records first.
const otherRefusals: Array<[name: string, source: string]> = [
  ["a repeat, then a bad indent", "a: 1\na: 2\nm:\n  b: 1\n c: 2\n"],
  ["a bad indent, then a repeat", "m:\n  b: 1\n c: 2\na: 1\na: 2\n"],
  ["a repeat, then a tab indent", "a: 1\na: 2\nm:\n\tb: 1\n"],
  ["a repeat, then an unclosed quote", 'a: 1\na: 2\nb: "x\n'],
  ["a repeat, then an unclosed map", "a: 1\na: 2\nb: {c: 1\n"],
  ["a repeat in an unclosed map", "{a: 1, a: 2\n"],
  ["a repeat with a malformed value", "{a: 1, a: [b: {c: 1, c: 2}, , ]}\n"],
  ["a repeated key with no value", "a: 1\na\n"],
  ["a repeated key with a bad escape", '"\\q": 1\n"\\q": 2\n'],
  ["a pair list holding a map of a repeated key", "!!pairs [{a: 1, a: 2}]\n"],
  ["an ordered map of a repeated key", "!!omap [a: 1, b: 2, a: 3]\n"],
  ["a repeat in the first of two documents", "a: 1\na: 2\n---\nb: 1\n"],
  ["a repeat in the second of two documents", "a: 1\n---\nb: 1\nb: 2\n"],
  ["a repeat in both of two documents", "a: 1\na: 2\n---\nb: 1\nb: 2\n"],
  ["two documents and no repeat", "a: 1\n---\na: 1\n"],
  ["a repeat before an unresolved alias", "a: 1\na: *x\n"],
  ["an unresolved alias", "a: *x\n"],
];

type Outcome =
  | { value: unknown }
  | { code: string | undefined; line?: number; column?: number };

/** What the library's own check makes of `source`. */
function libraryOutcome(source: string): Outcome {
  try {
    return {
      value: YAML.parse(source, { logLevel: "error", maxAliasCount: 100 }),
    };
  } catch (err) {
    if (!(err instanceof YAMLParseError)) return { code: undefined };
    const at = err.linePos?.[0];
    return { code: err.code, line: at?.line, column: at?.col };
  }
}

function refusalOf(parse: () => unknown): SensitiveYamlParseError | undefined {
  try {
    parse();
  } catch (err) {
    expect(err).toBeInstanceOf(SensitiveYamlParseError);
    return err as SensitiveYamlParseError;
  }
  return undefined;
}

describe("a repeated key", () => {
  test.each(documents)("%s", (_name, source, repeatedAt) => {
    const library = libraryOutcome(source);
    const refusals = [
      refusalOf(() => parseSensitiveYaml(source, LABEL)),
      refusalOf(() => editSensitiveYamlDocument(source, LABEL, () => {})),
    ];
    if (repeatedAt === undefined) {
      expect(refusals).toEqual([undefined, undefined]);
      expect({ value: parseSensitiveYaml(source, LABEL) }).toEqual(library);
      return;
    }
    const [line, column] = repeatedAt;
    expect(library).toEqual({ code: "DUPLICATE_KEY", line, column });
    for (const refusal of refusals) {
      expect(refusal?.position).toEqual({
        line,
        column,
        kind: "a duplicate key",
      });
      expect(refusal?.message).toBe(
        `${LABEL} could not be parsed as YAML: a duplicate key at line ${line}, column ${column}`,
      );
    }
  });

  test.each(otherRefusals)("beside other errors: %s", (_name, source) => {
    const library = libraryOutcome(source) as { code?: string };
    const refusal = refusalOf(() => parseSensitiveYaml(source, LABEL));
    expect(refusal).toBeDefined();
    expect({
      line: refusal?.position?.line,
      column: refusal?.position?.column,
      repeated: refusal?.position?.kind === "a duplicate key",
    }).toEqual({
      line: (library as { line?: number }).line,
      column: (library as { column?: number }).column,
      repeated: library.code === "DUPLICATE_KEY",
    });
  });
});

describe("the cost of the check", () => {
  const keyLines = (count: number) =>
    Array.from({ length: count }, (_, i) => `k${i}: 1`);

  test.each([
    ["block", (lines: string[]) => lines.join("\n")],
    ["flow", (lines: string[]) => `{${lines.join(", ")}}`],
  ])("one comparison for each key of a %s map", (_name, write) => {
    const keys = 2_000;
    const check = repeatedKeyCheck();
    let calls = 0;
    const doc = YAML.parseDocument(write(keyLines(keys)), {
      uniqueKeys: (firstKey, key) => {
        calls++;
        return check.uniqueKeys(firstKey, key);
      },
    });
    expect(calls).toBe(keys - 1);
    expect(check.realErrors(doc.errors)).toEqual([]);
  });

  test("a map of 40,000 keys parses, and its last key repeated is refused", () => {
    const lines = keyLines(40_000);
    const parsed = parseSensitiveYaml(lines.join("\n"), LABEL) as object;
    expect(Object.keys(parsed)).toHaveLength(40_000);
    const refusal = refusalOf(() =>
      parseSensitiveYaml([...lines, "k39999: 2"].join("\n"), LABEL),
    );
    expect(refusal?.position).toEqual({
      line: 40_001,
      column: 1,
      kind: "a duplicate key",
    });
  }, 15_000);
});
