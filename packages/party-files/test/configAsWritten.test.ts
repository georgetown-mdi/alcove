import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test } from "vitest";

import { readConfigAsWritten } from "../src/configAsWritten.ts";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-config-as-written-"));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/** What reading `source` gives, from the file and from the text, each with
 * the file named the same way. */
function readBothWays(source: string): unknown[] {
  const configFile = path.join(dir, "alcove.yaml");
  fs.writeFileSync(configFile, source);
  return [undefined, { source }].map((options) => {
    try {
      return readConfigAsWritten(configFile, options);
    } catch (error) {
      return String(error);
    }
  });
}

test.each([
  ["that is not YAML", "connection: [unclosed\n", /could not be parsed/],
  ["the schema refuses", "connection: {}\n", /not a valid exchange spec/],
  ["that is empty", "", /not a valid exchange spec/],
])(
  "a file %s is refused alike from its path and from its text",
  (_case, source, why) => {
    const [fromPath, fromText] = readBothWays(source);
    expect(fromPath).toMatch(why);
    expect(fromText).toBe(fromPath);
  },
);
