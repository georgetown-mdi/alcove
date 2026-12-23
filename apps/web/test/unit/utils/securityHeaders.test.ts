import { createHash } from "node:crypto";

import { describe, expect, test } from "vitest";

import { COLOR_SCHEME_SCRIPT_HASH_SOURCE } from "@alcove/page-serving/securityHeaders";
import { colorSchemeScriptSource } from "@utils/colorSchemeScript";

describe("the Content-Security-Policy", () => {
  test("admits the inline color-scheme script by its hash", () => {
    const digest = createHash("sha256")
      .update(colorSchemeScriptSource, "utf8")
      .digest("base64");
    expect(COLOR_SCHEME_SCRIPT_HASH_SOURCE).toBe(`'sha256-${digest}'`);
  });
});
