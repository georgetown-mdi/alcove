import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

// The engine's build writes the packed tarball's package.json through one
// helper, which drops `engines` and `allowScripts`. The rebuild check compares
// that file by sha256, so the output must depend on the input alone.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = "engine/private_set_intersection/javascript/scripts";
const HELPER = resolve(ROOT, SCRIPTS, "write-dist-package-json.mjs");
const SOURCE = resolve(ROOT, "engine/package.json");
const STRIPPED_FIELDS = ["engines", "allowScripts"];

const scratch = mkdtempSync(join(tmpdir(), "engine-dist-package-json-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const write = (name) => {
  const destination = join(scratch, name);
  execFileSync(process.execPath, [HELPER, SOURCE, destination]);
  return readFileSync(destination, "utf8");
};

describe("the packed tarball's package.json", () => {
  it("is engine/package.json without engines and allowScripts", () => {
    const source = JSON.parse(readFileSync(SOURCE, "utf8"));
    const expected = { ...source };
    for (const field of STRIPPED_FIELDS) delete expected[field];
    const written = write("first.json");
    expect(written).toBe(`${JSON.stringify(expected, null, 2)}\n`);
    for (const field of STRIPPED_FIELDS) {
      expect(Object.keys(JSON.parse(written))).not.toContain(field);
    }
  });

  it("is the same bytes on a second write", () => {
    expect(write("second.json")).toBe(write("third.json"));
  });

  it.each(["build-bundle.sh", "postrollup.sh"])(
    "is written by %s through the helper, not copied",
    (script) => {
      const body = readFileSync(resolve(ROOT, SCRIPTS, script), "utf8");
      expect(body).toMatch(/write-dist-package-json\.mjs"? package\.json /);
      expect(body).not.toMatch(/^\s*cp\b[^\n]*\bpackage\.json\b/m);
    },
  );
});
