import { describe, expect, test, vi } from "vitest";
import { YAMLMap } from "yaml";

import {
  editSensitiveYamlDocument,
  parseSensitiveYaml,
  SensitiveYamlParseError,
} from "../src/sensitiveFile.ts";

const LABEL = "the document";
const KIND =
  "an unsupported merge key (<<) instead of settings written out in full";
const YAML_1_1 = "%YAML 1.1\n---\n";

const readJsonValuesOnly = (source: string): unknown =>
  parseSensitiveYaml(source, LABEL, { jsonValuesOnly: true });

function refusalOf(source: string): SensitiveYamlParseError {
  try {
    readJsonValuesOnly(source);
  } catch (err) {
    expect(err).toBeInstanceOf(SensitiveYamlParseError);
    return err as SensitiveYamlParseError;
  }
  throw new Error("expected a refusal");
}

/** Documents the library merges, each to `{ secret: 1 }` under `c`, and where
 *  the first merge key is. */
const merging: Array<[name: string, source: string, at: [number, number]]> = [
  ["a map", `${YAML_1_1}c: {<<: {secret: 1}}\n`, [3, 5]],
  ["a block map", `${YAML_1_1}c:\n  <<:\n    secret: 1\n`, [4, 3]],
  ["an alias", `${YAML_1_1}a: &x {secret: 1}\nc:\n  <<: *x\n`, [5, 3]],
  ["a list", `${YAML_1_1}c: {<<: [{secret: 1}]}\n`, [3, 5]],
  ["a key tagged as text", `${YAML_1_1}c: {!!str <<: {secret: 1}}\n`, [3, 11]],
  ["a merge tag", "c: {!!merge <<: {secret: 1}}\n", [1, 13]],
  ["a merge tag on other text", "c: {!!merge b: {secret: 1}}\n", [1, 13]],
  ["a merge tag on quoted text", 'c: {!!merge "<<": {secret: 1}}\n', [1, 13]],
];

test.each(merging)(
  "refused: a merge of %s",
  (_name, source, [line, column]) => {
    expect(parseSensitiveYaml(source, LABEL)).toMatchObject({
      c: { secret: 1 },
    });
    const refusal = refusalOf(source);
    expect(refusal.message).toBe(
      `${LABEL} could not be parsed as YAML: ${KIND} at line ${line}, column ${column}`,
    );
    expect(refusal.position).toEqual({ line, column, kind: KIND });
    expect(refusal.cause).toBeUndefined();
  },
);

const NOT_JSON =
  "a date, set, ordered map or other value that JSON does not have";
const LIST_OR_MAP_KEY = "a key that is a list or map instead of plain text";

/** Each kind of value JSON does not have: the text before its position, and
 *  the rest. */
const notJson: Array<[name: string, tag: string, text: string]> = [
  ["an ordered map", "!!omap ", "[secret: 1]"],
  ["an empty ordered map", "!!omap ", "[]"],
  ["a set", "!!set ", "{secret}"],
  ["an empty set", "!!set ", "{}"],
  ["a date", "", "2026-01-15"],
  ["a tagged date", "!!timestamp ", "2026-01-15"],
  ["binary data", "!!binary ", "c2VjcmV0"],
  ["a merge tag's value", "!!merge ", "<<"],
];

/** Where each stands: the text before it, and after. */
const places: Array<[name: string, before: string, after: string]> = [
  ["the document", "", ""],
  ["a value", "{a: 1, b: ", "}"],
  ["a list item", "[1, ", "]"],
  ["a value of provider_options", "{provider_options: ", "}"],
  ["a value under provider_options", "{provider_options: {a: [", "]}}"],
  ["a key", "{a: 1, ? ", " : 2}"],
  ["a key under provider_options", "{provider_options: {? ", " : 2}}"],
];

describe.each(places)("refused: %s that is", (place, before, after) => {
  test.each(notJson)("%s", (_name, tag, text) => {
    const source = `${YAML_1_1}${before}${tag}${text}${after}\n`;
    const isKey = place.startsWith("a key");
    // A list or a map as a key is refused without the option too, and a key
    // with the merge tag is a merge.
    const kind =
      isKey && /^[[{]/.test(text)
        ? LIST_OR_MAP_KEY
        : isKey && tag === "!!merge "
          ? KIND
          : NOT_JSON;
    if (kind === NOT_JSON)
      expect(() => parseSensitiveYaml(source, LABEL)).not.toThrow();
    const refusal = refusalOf(source);
    const column = before.length + tag.length + 1;
    expect(refusal.message).toBe(
      `${LABEL} could not be parsed as YAML: ${kind} at line 3, column ${column}`,
    );
    expect(refusal.position).toEqual({ line: 3, column, kind });
  });
});

test.each<[name: string, source: string, at: [number, number]]>([
  ["a value of a block map", `${YAML_1_1}a: 1\nb: 2026-01-15\n`, [4, 4]],
  ["a set in block form", "a: !!set\n  ? secret\n  ? b\n", [2, 3]],
  ["an ordered map in block form", "a: !!omap\n  - secret: 1\n", [2, 3]],
  ["an anchor of an alias key", "a: &x !!binary c2Vj\n*x : 1\n", [1, 16]],
  ["an ordered map of a merge key", `${YAML_1_1}!!omap [<<: 1]\n`, [3, 8]],
])("refused at its start: %s", (_name, source, [line, column]) => {
  expect(() => parseSensitiveYaml(source, LABEL)).not.toThrow();
  expect(refusalOf(source).position).toEqual({ line, column, kind: NOT_JSON });
});

test("a list of pairs reads as a list of maps of one key each", () => {
  expect(readJsonValuesOnly("!!pairs [a: 1, b: 2, a: 3]\n")).toEqual([
    { a: 1 },
    { b: 2 },
    { a: 3 },
  ]);
});

test.each([
  ["numbers, booleans and null as keys", "1: a\n-2.5: b\ntrue: c\nnull: d\n"],
  ["a date as text", `${YAML_1_1}"2026-01-15": "2026-01-15"\n`],
  ["a date with no tag", "2026-01-15: 2026-01-15\n"],
  [
    "the tags of a set and of an ordered map on the other kind",
    "a: !!set [b]\nc: !!omap {d: 1}\n",
  ],
  ["plain text", "a: &x {b: 1}\n<<: *x\n"],
  ["quoted text", `${YAML_1_1}"<<": {b: 1}\n`],
  ["a value", `${YAML_1_1}a: <<\n`],
  ["an alias of the text", `${YAML_1_1}a: &x <<\n*x : {b: 1}\n`],
  ["nothing of it, under YAML 1.1", `${YAML_1_1}a: &x {b: 1}\nc: *x\n`],
])("read as without the option: %s", (_name, source) => {
  expect(readJsonValuesOnly(source)).toEqual(parseSensitiveYaml(source, LABEL));
});

test("the first refused key is the one named", () => {
  const merge = "c: {<<: {a: 1}}\n";
  const list = "[a]: 1\n";
  expect(refusalOf(YAML_1_1 + merge + list).position?.line).toBe(3);
  expect(refusalOf(YAML_1_1 + merge + list).position?.kind).toBe(KIND);
  expect(refusalOf(YAML_1_1 + list + merge).position?.line).toBe(3);
  expect(refusalOf(YAML_1_1 + list + merge).position?.kind).not.toBe(KIND);
});

test("a merge is refused before any value is built", () => {
  const maps = vi.spyOn(YAMLMap.prototype, "toJSON");
  refusalOf(`${YAML_1_1}${"{<<: ".repeat(50)}{a: 1}${"}".repeat(50)}\n`);
  expect(maps).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

test("an edited document may merge", () => {
  const source = `${YAML_1_1}a: &x {b: 1}\nc:\n  <<: *x\n`;
  expect(
    editSensitiveYamlDocument(source, LABEL, (doc) => doc.set("d", 2)),
  ).toContain("<<: *x");
});
