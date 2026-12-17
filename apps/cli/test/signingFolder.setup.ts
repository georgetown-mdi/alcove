import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll } from "vitest";

// The default signing folder of every test file is an empty temporary folder,
// never the home folder of whoever runs the suite, and no file runs as the
// image unless it sets ALCOVE_SIGNING_DIR itself.
const signingHome = mkdtempSync(path.join(tmpdir(), "alcove-signing-home-"));
process.env["XDG_CONFIG_HOME"] = signingHome;
process.env["LOCALAPPDATA"] = signingHome;
delete process.env["ALCOVE_SIGNING_DIR"];

afterAll(() => {
  rmSync(signingHome, { recursive: true, force: true });
});
