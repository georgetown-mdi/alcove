import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import setup from "./realTmpdir.mjs";

let scratch;

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(scratch, { recursive: true, force: true });
});

// os.tmpdir() does not read TMPDIR on Windows.
test.skipIf(process.platform === "win32")(
  "a temporary folder reached through a link is replaced by its real path",
  () => {
    scratch = realpathSync(mkdtempSync(join(tmpdir(), "real-tmpdir-")));
    const real = join(scratch, "real");
    const link = join(scratch, "link");
    mkdirSync(real);
    symlinkSync(real, link);
    vi.stubEnv("TMPDIR", link);

    setup();

    expect(tmpdir()).toBe(real);
  },
);
