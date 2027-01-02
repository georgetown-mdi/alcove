import { describe, expect, test, vi } from "vitest";
import YAML, { YAMLMap, YAMLSeq } from "yaml";

import {
  editSensitiveYamlDocument,
  parseSensitiveYaml,
  SensitiveYamlParseError,
} from "../src/sensitiveFile.ts";

const LABEL = "the document";
const KIND = "a key that is a list or map instead of plain text";

const readers: Array<[string, (source: string) => unknown]> = [
  ["read", (source) => parseSensitiveYaml(source, LABEL)],
  ["edited", (source) => editSensitiveYamlDocument(source, LABEL, () => {})],
];

function refusalOf(run: () => unknown): SensitiveYamlParseError {
  try {
    run();
  } catch (err) {
    expect(err).toBeInstanceOf(SensitiveYamlParseError);
    return err as SensitiveYamlParseError;
  }
  throw new Error("expected a refusal");
}

/** Documents with a list or a map as a key, and where the first one is. */
const refused: Array<[name: string, source: string, at: [number, number]]> = [
  ["a flow map", "{secret: 1}: 2\n", [1, 1]],
  ["a flow list", "a: 1\n[secret]: 2\n", [2, 1]],
  ["an empty list", "{[]: 1}\n", [1, 2]],
  ["an empty map with no value", "{{}}\n", [1, 2]],
  ["a block map", "? secret: 1\n: 2\n", [1, 3]],
  ["a block map in a block map", "? ? secret: 1\n  : 2\n: 3\n", [1, 3]],
  ["a block list", "a:\n  ? - secret\n  : 2\n", [2, 5]],
  ["an ordered map", "? !!omap [secret: 1]\n: 2\n", [1, 10]],
  ["a set", "? !!set {secret}\n: 2\n", [1, 9]],
  ["a list with an anchor", "? &x [secret]\n: 2\n", [1, 6]],
  ["an alias of a list", "a: &x [secret]\n*x : 2\n", [2, 1]],
  ["an alias of a map", "- &x {secret: 1}\n- {*x : 2}\n", [2, 4]],
  ["an alias of a list around it", "&x [secret, {*x : 1}]\n", [1, 14]],
  ["a member of a set", "!!set {a, [secret]}\n", [1, 11]],
  ["an item of an ordered map", "!!omap [a: 1, [secret]: 2]\n", [1, 15]],
  ["an item of a list of pairs", "!!pairs [[secret]: 2]\n", [1, 10]],
  ["a key in a list in a value", "a: [b, {c: [{[secret]: 1}]}]\n", [1, 14]],
  ["a key inside a key", "{{[secret]: 1}: 2}\n", [1, 2]],
  ["the first of two", "[secret]: 1\n{b: 1}: 2\n", [1, 1]],
  ["under YAML 1.1", "%YAML 1.1\n---\n[secret]: 1\n", [3, 1]],
];

/** Documents whose keys are all scalars. */
const read: Array<[name: string, source: string]> = [
  ["a number", "1: a\n"],
  ["null", "null: a\n"],
  ["an empty key", "? \n: a\n"],
  ["a boolean", "true: a\n"],
  ["quoted text", "'[a]': 1\n\"{b: 1}\": 2\n"],
  ["text over lines", "? |\n  a\n  b\n: 1\n"],
  ["a tagged key", "!!str 1: a\n"],
  ["an alias of a scalar", "a: &x b\n*x : 1\n"],
  [
    "an alias of a scalar named as an earlier list",
    "- &x [1]\n- &x b\n- {*x : 1}\n",
  ],
  ["a merge key", "a: &x {b: 1}\n<<: *x\n"],
  ["a merge key under YAML 1.1", "%YAML 1.1\n---\na: &x {b: 1}\n<<: *x\n"],
  ["a set", "!!set {a, 1}\n"],
];

describe.each(readers)("a key of a document that is %s", (_reader, run) => {
  test.each(refused)("refused: %s", (_name, source, [line, column]) => {
    expect(YAML.parseDocument(source).errors).toEqual([]);
    const refusal = refusalOf(() => run(source));
    expect(refusal.message).toBe(
      `${LABEL} could not be parsed as YAML: ${KIND} at line ${line}, column ${column}`,
    );
    expect(refusal.position).toEqual({ line, column, kind: KIND });
    expect(refusal.cause).toBeUndefined();
  });

  test.each(read)("read: %s", (_name, source) => {
    expect(() => run(source)).not.toThrow();
  });

  test("an error of the library is named before it", () => {
    const refusal = refusalOf(() => run("[secret]: 1\na: 1\na: 2\n"));
    expect(refusal.position).toEqual({
      line: 3,
      column: 1,
      kind: "a duplicate key",
    });
  });

  test("a document of nested keys is refused before its values are built", () => {
    const maps = vi.spyOn(YAMLMap.prototype, "toJSON");
    const lists = vi.spyOn(YAMLSeq.prototype, "toJSON");
    const source = `${"{".repeat(300)}a${"}".repeat(300)}\n`;
    expect(refusalOf(() => run(source)).position).toEqual({
      line: 1,
      column: 2,
      kind: KIND,
    });
    expect(maps).not.toHaveBeenCalled();
    expect(lists).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

test.each(read)(
  "a scalar key reads as the library reads it: %s",
  (_name, source) => {
    expect(parseSensitiveYaml(source, LABEL)).toEqual(
      YAML.parse(source, { logLevel: "error" }),
    );
  },
);
