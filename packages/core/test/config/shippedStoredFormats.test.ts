import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, test } from "vitest";

import { parseExchangeSpec } from "../../src/config/exchangeSpec.ts";
import { KeyFileSchema } from "../../src/config/keyFile.ts";
import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";

// docs/spec/EXCHANGE_FILE.md, Reading what a shipped build wrote.
const SHIPPED = new URL("./fixtures/shipped/", import.meta.url);
const CHANGELOG = new URL("../../../../CHANGELOG.md", import.meta.url);

/** The first release whose files every later build reads. */
const FIRST_KEPT_RELEASE = "0.9.0-beta.1";

const builds = readdirSync(SHIPPED, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name);

interface Version {
  core: number[];
  prerelease: string[];
}

function parseVersion(text: string): Version {
  const [core, prerelease] = text.split(/-(.*)/s);
  return {
    core: core.split(".").map(Number),
    prerelease: prerelease === undefined ? [] : prerelease.split("."),
  };
}

function compareIdentifiers(a: string, b: string): number {
  const numericA = /^\d+$/.test(a);
  const numericB = /^\d+$/.test(b);
  if (numericA && numericB) return Number(a) - Number(b);
  if (numericA !== numericB) return numericA ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Semantic-version precedence of two `X.Y.Z[-prerelease]` strings. */
function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let i = 0; i < 3; i += 1) {
    if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  }
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return b.prerelease.length - a.prerelease.length;
  }
  const shared = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < shared; i += 1) {
    const order = compareIdentifiers(a.prerelease[i], b.prerelease[i]);
    if (order !== 0) return order;
  }
  return a.prerelease.length - b.prerelease.length;
}

function releasedVersions(): string[] {
  const headings = readFileSync(CHANGELOG, "utf8").matchAll(
    /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\] - \d{4}-\d{2}-\d{2}\s*$/gm,
  );
  return [...headings].map((match) => match[1]);
}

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
  test("the version comparison orders prereleases before their release", () => {
    const ordered = ["0.1.0", "0.9.0-beta.1", "0.9.0-beta.2", "0.9.0-beta.10"];
    ordered.push("0.9.0-rc.1", "0.9.0", "0.9.1", "0.10.0", "1.0.0");
    for (let i = 1; i < ordered.length; i += 1) {
      expect(compareVersions(ordered[i - 1], ordered[i])).toBeLessThan(0);
      expect(compareVersions(ordered[i], ordered[i - 1])).toBeGreaterThan(0);
    }
    expect(compareVersions("0.9.0-beta.1", FIRST_KEPT_RELEASE)).toBe(0);
  });

  test("CHANGELOG.md names the first kept release", () => {
    expect(releasedVersions()).toContain(FIRST_KEPT_RELEASE);
  });

  test("every release from the first kept one has its files", () => {
    const missing = releasedVersions()
      .filter((version) => compareVersions(version, FIRST_KEPT_RELEASE) >= 0)
      .filter((version) => !builds.includes(`v${version}`));
    expect(
      missing,
      "a release in CHANGELOG.md has no directory under fixtures/shipped/: add the files its CLI wrote, as fixtures/shipped/README.md states",
    ).toEqual([]);
  });

  describe.each(builds)("%s", (release) => {
    const configs = filesOf(release, ".alcove.yaml");
    const keyFiles = filesOf(release, ".alcove.key");

    test("holds an alcove.yaml and a key file", () => {
      expect(configs.length).toBeGreaterThan(0);
      expect(keyFiles.length).toBeGreaterThan(0);
    });

    test.each(configs)("reads %s as it was written", async (name) => {
      const raw = parseSensitiveYaml(textOf(release, name), name);
      await expect(parseExchangeSpec(raw)).toMatchFileSnapshot(
        expectedPathOf(release, name),
      );
    });

    test.each(keyFiles)("reads %s as it was written", async (name) => {
      const raw = parseSensitiveJson(textOf(release, name), name);
      await expect(KeyFileSchema.parse(raw)).toMatchFileSnapshot(
        expectedPathOf(release, name),
      );
    });
  });
});
