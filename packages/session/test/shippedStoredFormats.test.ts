import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { KeyFileSchema } from "../src/keyFile.ts";
import { parseSensitiveJson } from "@alcove/document-schema/sensitiveFile";

// docs/spec/EXCHANGE_FILE.md, Reading what a shipped build wrote.
const SHIPPED = new URL("../../testkit/shipped/", import.meta.url);

const builds = readdirSync(SHIPPED, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

function filesOf(release: string, suffix: string): string[] {
  return readdirSync(new URL(`${release}/`, SHIPPED)).filter((name) =>
    name.endsWith(suffix),
  );
}

function textOf(release: string, name: string): string {
  return readFileSync(new URL(`${release}/${name}`, SHIPPED), "utf8");
}

function expectedPathOf(release: string, name: string): string {
  return new URL(`${release}/${name}.expected`, SHIPPED).pathname;
}

describe("files a served build wrote", () => {
  describe.each(builds)("%s", (release) => {
    const keyFiles = filesOf(release, ".alcove.key");

    test.each(keyFiles)("reads %s as it was written", async (name) => {
      const raw = parseSensitiveJson(textOf(release, name), name);
      await expect(KeyFileSchema.parse(raw)).toMatchFileSnapshot(
        expectedPathOf(release, name),
      );
    });
  });
});
