import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { parseExchangeSpec } from "../../src/config/exchangeSpec";
import { KeyFileSchema } from "../../src/config/keyFile";
import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "../../src/sensitiveFile";

// Each directory under fixtures/shipped/ is a shipped release, holding the
// alcove.yaml and key files that release's CLI wrote, byte for byte except as
// the directory's README states. Every one must read at this build
// (docs/spec/EXCHANGE_FILE.md, Reading what a shipped build wrote).
const SHIPPED = new URL("./fixtures/shipped/", import.meta.url);

const releases = readdirSync(SHIPPED, { withFileTypes: true })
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

describe("files a shipped release wrote", () => {
  test("a release is recorded", () => {
    expect(releases).toContain("v0.9.0-beta.1");
  });

  describe.each(releases)("%s", (release) => {
    const configs = filesOf(release, ".alcove.yaml");
    const keyFiles = filesOf(release, ".alcove.key");

    test("holds an alcove.yaml and a key file", () => {
      expect(configs.length).toBeGreaterThan(0);
      expect(keyFiles.length).toBeGreaterThan(0);
    });

    test.each(configs)("reads %s", (name) => {
      const raw = parseSensitiveYaml(textOf(release, name), name);
      expect(parseExchangeSpec(raw)).toBeDefined();
    });

    test.each(keyFiles)("reads %s", (name) => {
      const raw = parseSensitiveJson(textOf(release, name), name);
      expect(KeyFileSchema.parse(raw).sharedSecret).toBeDefined();
    });
  });
});
