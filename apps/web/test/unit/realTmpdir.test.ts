import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";

import { expect, test } from "vitest";

test("the temporary folder tests build paths under is a real path", () => {
  expect(tmpdir()).toBe(realpathSync(tmpdir()));
});
