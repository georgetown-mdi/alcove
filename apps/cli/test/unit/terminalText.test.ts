import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { expect, test } from "vitest";

// docs/ACCESSIBILITY.md rests on the CLI printing no color, font, or bell of
// its own (Section 508, 302.3, 302.4 and 503.2). Read from source, so text a
// dependency writes is not covered.

const sourceRoot = path.resolve(import.meta.dirname, "../../src");

/** The one escape in use: erase to the end of the line (psiProgressDisplay). */
const ERASE_TO_END_OF_LINE = /\\x1b\[K/g;

const ESCAPE_OR_BELL =
  /\\x1b|\\x07|\\u001b|\\u0007|\\u\{0*(1b|7)\}|\\e\[|\bstyleText\b/i;

test("the CLI's source writes no terminal color, style, or bell", () => {
  const files = readdirSync(sourceRoot, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .filter((file) =>
      ESCAPE_OR_BELL.test(
        readFileSync(path.join(sourceRoot, file), "utf8").replace(
          ERASE_TO_END_OF_LINE,
          "",
        ),
      ),
    );
  expect(files).toEqual([]);
});
