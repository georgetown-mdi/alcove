import { expect, test, vi } from "vitest";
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

const readRefusingMerges = (source: string): unknown =>
  parseSensitiveYaml(source, LABEL, { refuseMerges: true });

function refusalOf(source: string): SensitiveYamlParseError {
  try {
    readRefusingMerges(source);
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

test.each([
  ["plain text", "a: &x {b: 1}\n<<: *x\n"],
  ["quoted text", `${YAML_1_1}"<<": {b: 1}\n`],
  ["a value", `${YAML_1_1}a: <<\n`],
  ["an alias of the text", `${YAML_1_1}a: &x <<\n*x : {b: 1}\n`],
  ["nothing of it, under YAML 1.1", `${YAML_1_1}a: &x {b: 1}\nc: *x\n`],
])("read as without the option: %s", (_name, source) => {
  expect(readRefusingMerges(source)).toEqual(parseSensitiveYaml(source, LABEL));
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
